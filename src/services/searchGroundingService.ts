import { getGeminiClient, MAYA_TEXT_MODEL } from '../geminiClient.js';

export type GroundedSearchMode = 'price' | 'safety' | 'nutrition' | 'recipe' | 'general';

export interface GroundedSource {
  title: string;
  uri: string;
}

export interface GroundedSearchResult {
  query: string;
  mode: GroundedSearchMode;
  answer: string;
  sources: GroundedSource[];
  search_queries: string[];
  model: string;
  grounded: boolean;
  timestamp: string;
}

export class GroundedSearchError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'GroundedSearchError';
    this.statusCode = statusCode;
  }
}

export function extractGroundingSources(response: any): {
  sources: GroundedSource[];
  searchQueries: string[];
} {
  const seen = new Set<string>();
  const sources: GroundedSource[] = [];
  const searchQueries: string[] = [];
  const seenQueries = new Set<string>();

  const pushSource = (rawUri: unknown, rawTitle?: unknown) => {
    const uri = String(rawUri || '').trim();
    if (!uri || !/^https?:\/\//i.test(uri) || seen.has(uri)) return;
    seen.add(uri);
    const title = String(rawTitle || '').trim() || uri;
    sources.push({ title: title.slice(0, 140), uri: uri.slice(0, 500) });
  };

  const pushQuery = (rawQ: unknown) => {
    const q = String(rawQ || '').trim();
    if (!q || seenQueries.has(q) || searchQueries.length >= 6) return;
    seenQueries.add(q);
    searchQueries.push(q);
  };

  // 1. Interactions API: steps (`model_output` -> `content` -> `annotations`, `google_search_call` / `google_search_result`)
  const steps = Array.isArray(response?.steps) ? response.steps : [];
  for (const step of steps) {
    if (step?.type === 'model_output') {
      const blocks = Array.isArray(step.content) ? step.content : [];
      for (const block of blocks) {
        const anns = Array.isArray(block?.annotations) ? block.annotations : [];
        for (const ann of anns) {
          if ((ann?.type === 'url_citation' || !ann?.type) && (ann?.url || ann?.uri)) {
            pushSource(ann.url || ann.uri, ann.title);
          }
        }
      }
    } else if (step?.type === 'google_search_call') {
      const queries = Array.isArray(step?.arguments?.queries) ? step.arguments.queries : [];
      for (const q of queries) pushQuery(q);
    } else if (step?.type === 'google_search_result') {
      const results = Array.isArray(step?.result) ? step.result : [];
      for (const r of results) {
        pushSource(r?.url || r?.uri, r?.title);
      }
    }
  }

  // 2. Interactions API: outputs (`text` blocks with `annotations`)
  const outputs = Array.isArray(response?.outputs) ? response.outputs : [];
  for (const item of outputs) {
    const anns = Array.isArray(item?.annotations) ? item.annotations : [];
    for (const ann of anns) {
      if ((ann?.type === 'url_citation' || !ann?.type) && (ann?.url || ann?.uri)) {
        pushSource(ann.url || ann.uri, ann.title);
      }
    }
  }

  // 3. Legacy generateContent metadata (`candidates[0].groundingMetadata`)
  const metadata = response?.candidates?.[0]?.groundingMetadata;
  const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  for (const chunk of chunks) {
    pushSource(chunk?.web?.uri, chunk?.web?.title);
    if (sources.length >= 10) break;
  }

  const webSearchQueries = Array.isArray(metadata?.webSearchQueries) ? metadata.webSearchQueries : [];
  for (const q of webSearchQueries) pushQuery(q);

  return { sources: sources.slice(0, 10), searchQueries };
}

function extractInteractionText(interaction: any): string {
  const direct = typeof interaction?.output_text === 'string' ? interaction.output_text.trim() : '';
  if (direct) return direct;

  const outputs = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
  const fromOutputs = outputs
    .filter((o: any) => o?.type === 'text' && typeof o.text === 'string')
    .map((o: any) => o.text)
    .join('\n')
    .trim();
  if (fromOutputs) return fromOutputs;

  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  const stepParts: string[] = [];
  for (const step of steps) {
    if (step?.type !== 'model_output') continue;
    for (const block of step?.content || []) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        stepParts.push(block.text);
      }
    }
  }
  return stepParts.join('\n').trim();
}

function mapGeminiError(err: any): GroundedSearchError {
  const rawMsg = String(err?.message || err || 'Live web search request failed.');
  const status = Number(err?.status || err?.code || 0);

  if (/timed out|timeout|aborted/i.test(rawMsg)) {
    return new GroundedSearchError('Live web search timed out. Please try a shorter query or retry.', 504);
  }
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(rawMsg)) {
    return new GroundedSearchError('Gemini API key is invalid. Please check GEMINI_API_KEY in Settings > Secrets.', 400);
  }
  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(rawMsg)) {
    return new GroundedSearchError('Gemini API access was denied. Please check your GEMINI_API_KEY in Settings > Secrets.', 403);
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(rawMsg)) {
    return new GroundedSearchError('Live web search rate limit reached. Please wait a moment and try again.', 429);
  }
  return new GroundedSearchError(rawMsg, status >= 400 && status < 600 ? status : 502);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new GroundedSearchError('Live web search timed out.', 504)), timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

class SearchGroundingService {
  async searchKitchenWeb(
    query: string,
    mode: GroundedSearchMode = 'general',
    region = 'India'
  ): Promise<GroundedSearchResult> {
    const cleanQuery = String(query || '').trim().slice(0, 240);
    if (!cleanQuery) {
      throw new GroundedSearchError('Please enter a search query.', 400);
    }

    const ai = getGeminiClient();
    if (!ai) {
      throw new GroundedSearchError(
        'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable live web search.',
        503
      );
    }

    const modeInstructions: Record<GroundedSearchMode, string> = {
      price: `You are Kitchen Mate's live grocery price intelligence analyst for ${region}. Use Google Search to find current, up-to-date retail grocery prices, typical pack sizes, supermarket comparisons (e.g., BigBasket, Blinkit, Zepto, DMart, local markets), and seasonal price trends in INR (₹) when applicable. Be concise, factual, and clearly state price ranges.`,
      safety: `You are Kitchen Mate's food safety and shelf-life specialist. Use Google Search to verify current USDA, FDA, or FSSAI food storage durations, spoilage indicators, safe reheating temperatures, or active food recall advisories. Keep advice crisp, structured, and safety-first.`,
      nutrition: `You are Kitchen Mate's culinary nutrition analyst. Use Google Search to provide accurate, up-to-date nutritional profiles (calories, protein, carbs, fiber, sugar, sodium per 100g or serving), allergen warnings, and healthier pantry swaps.`,
      recipe: `You are Kitchen Mate's culinary research chef. Use Google Search to share authentic cooking techniques, smart ingredient substitutions, flavor pairings, and quick zero-waste tips.`,
      general: `You are Kitchen Mate's live culinary and kitchen intelligence researcher. Use Google Search to provide accurate, up-to-date, concise answers to food, grocery, cooking, nutrition, and storage questions.`,
    };

    const systemInstruction = `${modeInstructions[mode]} Format your answer cleanly in 3 to 6 concise bullet points or short paragraphs with real numbers and units. Never invent sources.`;

    try {
      const interaction = await withTimeout(
        (ai as any).interactions.create({
          model: MAYA_TEXT_MODEL,
          input: cleanQuery,
          system_instruction: systemInstruction,
          tools: [{ type: 'google_search' }],
          generation_config: { thinking_level: 'low' },
          store: false,
        }),
        25_000
      );

      const answer = extractInteractionText(interaction);
      const { sources, searchQueries } = extractGroundingSources(interaction);

      return {
        query: cleanQuery,
        mode,
        answer: answer || 'No live summary returned for this query.',
        sources,
        search_queries: searchQueries,
        model: MAYA_TEXT_MODEL,
        grounded: sources.length > 0 || searchQueries.length > 0,
        timestamp: new Date().toISOString(),
      };
    } catch (err: any) {
      if (err instanceof GroundedSearchError) throw err;
      throw mapGeminiError(err);
    }
  }
}

export const searchGroundingService = new SearchGroundingService();
