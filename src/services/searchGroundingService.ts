import { ThinkingLevel } from '@google/genai';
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

export function extractGroundingSources(response: any): {
  sources: GroundedSource[];
  searchQueries: string[];
} {
  const metadata = response?.candidates?.[0]?.groundingMetadata;
  const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  const seen = new Set<string>();
  const sources: GroundedSource[] = [];

  for (const chunk of chunks) {
    const uri = String(chunk?.web?.uri || '').trim();
    const title = String(chunk?.web?.title || '').trim() || uri;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      sources.push({ title: title.slice(0, 140), uri: uri.slice(0, 500) });
      if (sources.length >= 10) break;
    }
  }

  const searchQueries = Array.isArray(metadata?.webSearchQueries)
    ? metadata.webSearchQueries.map((q: any) => String(q).trim()).filter(Boolean).slice(0, 6)
    : [];

  return { sources, searchQueries };
}

class SearchGroundingService {
  async searchKitchenWeb(
    query: string,
    mode: GroundedSearchMode = 'general',
    region = 'India'
  ): Promise<GroundedSearchResult> {
    const cleanQuery = String(query || '').trim().slice(0, 240);
    if (!cleanQuery) {
      throw new Error('Please enter a search query.');
    }

    const ai = getGeminiClient();
    if (!ai) {
      throw new Error('Gemini API key is not configured on the server.');
    }

    const modeInstructions: Record<GroundedSearchMode, string> = {
      price: `You are Kitchen Mate's live grocery price intelligence analyst for ${region}. Use Google Search to find current, up-to-date retail grocery prices, typical pack sizes, supermarket comparisons (e.g., BigBasket, Blinkit, Zepto, DMart, local markets), and seasonal price trends in INR (₹) when applicable. Be concise, factual, and clearly state price ranges.`,
      safety: `You are Kitchen Mate's food safety and shelf-life specialist. Use Google Search to verify current USDA, FDA, or FSSAI food storage durations, spoilage indicators, safe reheating temperatures, or active food recall advisories. Keep advice crisp, structured, and safety-first.`,
      nutrition: `You are Kitchen Mate's culinary nutrition analyst. Use Google Search to provide accurate, up-to-date nutritional profiles (calories, protein, carbs, fiber, sugar, sodium per 100g or serving), allergen warnings, and healthier pantry swaps.`,
      recipe: `You are Kitchen Mate's culinary research chef. Use Google Search to share authentic cooking techniques, smart ingredient substitutions, flavor pairings, and quick zero-waste tips.`,
      general: `You are Kitchen Mate's live culinary and kitchen intelligence researcher. Use Google Search to provide accurate, up-to-date, concise answers to food, grocery, cooking, nutrition, and storage questions.`,
    };

    const response = await ai.models.generateContent({
      model: MAYA_TEXT_MODEL,
      contents: cleanQuery,
      config: {
        systemInstruction: `${modeInstructions[mode]} Format your answer cleanly in 3 to 6 concise bullet points or short paragraphs with real numbers and units. Never invent sources.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        tools: [{ googleSearch: {} }],
      },
    });

    const answer = String(response.text || '').trim();
    const { sources, searchQueries } = extractGroundingSources(response);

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
  }
}

export const searchGroundingService = new SearchGroundingService();
