import {
  listCommandMetadata,
  MayaCommandContext,
  runRegisteredCommand,
} from '../../services/mayaCommandRegistry.js';
import { AIToolCall } from '../types.js';

export interface NormalizedToolExtraction {
  toolCalls: AIToolCall[];
  cleanReplyText: string | null;
  rejectedTools: string[];
  usedStructuredEnvelope: boolean;
}

export interface ExecutedToolOutcome {
  name: string;
  args: Record<string, any>;
  status: 'success' | 'error';
  result?: any;
  error?: string;
}

const MAX_TOOL_CALLS_PER_TURN = 4;
const FORBIDDEN_ARG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainArgs(raw: unknown): Record<string, any> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_ARG_KEYS.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizePlainArgs(v);
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 25).map((el) =>
        el && typeof el === 'object' && !Array.isArray(el) ? sanitizePlainArgs(el) : el
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function getRegisteredToolNameSet(): Set<string> {
  return new Set(listCommandMetadata().map((m) => m.id));
}

/**
 * Generates a concise tool specification prompt block for providers without native
 * Gemini function-calling (Groq, Ollama) so they can emit validated JSON tool requests.
 */
export function buildToolPromptCatalog(maxTools = 24): string {
  const specs = listCommandMetadata()
    .slice(0, maxTools)
    .map((m) => {
      const req = m.required_params.length > 0 ? ` required=[${m.required_params.join(',')}]` : '';
      return `- ${m.id} (${m.permission}${req}): ${m.description}`;
    })
    .join('\n');

  return [
    'Approved Kitchen Mate tools (you may ONLY invoke names from this list):',
    specs,
    'If a kitchen action or live lookup is needed, reply ONLY with valid JSON: {"tool_calls":[{"name":"<tool_id>","args":{...}}],"reply":"<optional short spoken reply>"}.',
    'If no tool is needed, reply concisely in plain text (1-3 sentences, no markdown).',
  ].join('\n');
}

function tryExtractJsonEnvelope(rawText: string): Record<string, any> | null {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push(trimmed);
  }
  const fenced = trimmed.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  if (fenced && fenced[1]) {
    candidates.push(fenced[1].trim());
  }

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.tool === 'string' || Array.isArray(parsed.tool_calls)) {
          return parsed;
        }
      }
    } catch {
      // Ignore non-JSON text
    }
  }
  return null;
}

/**
 * Normalizes tool calls from either native provider function-calling (Gemini/OpenAI-style)
 * or application-side JSON envelopes (Groq/Ollama), strictly filtering against the approved
 * Kitchen Mate command registry.
 */
export function extractNormalizedToolCalls(
  rawText: string,
  nativeCalls: AIToolCall[] = [],
  allowedTools: Set<string> = getRegisteredToolNameSet()
): NormalizedToolExtraction {
  const validated: AIToolCall[] = [];
  const rejectedTools: string[] = [];

  if (Array.isArray(nativeCalls) && nativeCalls.length > 0) {
    for (const fc of nativeCalls) {
      if (validated.length >= MAX_TOOL_CALLS_PER_TURN) break;
      const name = String(fc?.name || '').trim();
      if (!name) continue;
      if (!allowedTools.has(name)) {
        rejectedTools.push(name);
        continue;
      }
      validated.push({
        id: fc.id,
        name,
        args: sanitizePlainArgs(fc.args),
      });
    }
    return {
      toolCalls: validated,
      cleanReplyText: String(rawText || '').trim() || null,
      rejectedTools,
      usedStructuredEnvelope: false,
    };
  }

  const envelope = tryExtractJsonEnvelope(rawText);
  if (!envelope) {
    return {
      toolCalls: [],
      cleanReplyText: String(rawText || '').trim() || null,
      rejectedTools: [],
      usedStructuredEnvelope: false,
    };
  }

  const rawCalls: Array<{ name: string; args?: any }> = [];
  if (Array.isArray(envelope.tool_calls)) {
    for (const tc of envelope.tool_calls) {
      if (tc && typeof tc.name === 'string') {
        rawCalls.push({ name: tc.name, args: tc.args ?? tc.arguments });
      }
    }
  } else if (typeof envelope.tool === 'string') {
    rawCalls.push({ name: envelope.tool, args: envelope.args ?? envelope.arguments });
  }

  for (const tc of rawCalls) {
    if (validated.length >= MAX_TOOL_CALLS_PER_TURN) break;
    const name = String(tc.name || '').trim();
    if (!name) continue;
    if (!allowedTools.has(name)) {
      rejectedTools.push(name);
      continue;
    }
    validated.push({
      name,
      args: sanitizePlainArgs(tc.args),
    });
  }

  const replyField = typeof envelope.reply === 'string' ? envelope.reply.trim() : '';
  return {
    toolCalls: validated,
    cleanReplyText: replyField || null,
    rejectedTools,
    usedStructuredEnvelope: true,
  };
}

/**
 * Executes normalized tool calls strictly through the single central mayaCommandRegistry.
 */
export async function executeNormalizedToolCalls(
  toolCalls: AIToolCall[],
  cmdCtx: MayaCommandContext
): Promise<ExecutedToolOutcome[]> {
  const outcomes: ExecutedToolOutcome[] = [];
  for (const call of toolCalls.slice(0, MAX_TOOL_CALLS_PER_TURN)) {
    const res = await runRegisteredCommand(call.name, call.args, cmdCtx);
    if (res && typeof res === 'object' && res.error) {
      outcomes.push({
        name: call.name,
        args: call.args,
        status: 'error',
        error: String(res.error),
      });
    } else {
      outcomes.push({
        name: call.name,
        args: call.args,
        status: 'success',
        result: res,
      });
    }
  }
  return outcomes;
}
