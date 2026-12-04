export function round2(n: number): number {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function round1(n: number): number {
  return Math.round(Number(n || 0) * 10) / 10;
}

/**
 * Extract the first JSON object or array from an LLM response (handles markdown code fences).
 */
export function extractJson(text: string): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) return fenced[1].trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return trimmed;
  }
  const objStart = trimmed.indexOf('{');
  const objEnd = trimmed.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    return trimmed.slice(objStart, objEnd + 1);
  }
  return null;
}

export function stripBase64DataUri(b64: string, defaultMime = 'image/jpeg'): { mimeType: string; data: string } {
  const match = String(b64 || '').match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  return { mimeType: defaultMime, data: String(b64 || '') };
}
