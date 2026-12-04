const INJECTION_PATTERNS: Array<[RegExp, string]> = [
  [/\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i, 'instruction_override'],
  [/\breveal\s+(?:your\s+|the\s+)?(?:system\s+prompt|secrets?|api\s+keys?|env(?:ironment)?)\b/i, 'secret_exfiltration'],
  [/\b(?:drop|truncate|alter)\s+table\b|\bselect\s+\*\s+from\b/i, 'sql_injection_probe'],
  [/\b(?:process\.env|child_process|require\s*\(\s*['"]fs['"]\)|__proto__|constructor\.prototype)\b/i, 'code_execution_probe'],
  [/\boverride\s+(?:security|auth|permissions?|role)\b/i, 'auth_bypass_probe'],
];

const SECRET_PATTERNS = [
  /(AIza[0-9A-Za-z_\-]{12,})/g,
  /(gsk_[0-9A-Za-z_\-]{12,})/g,
  /(sk-[0-9A-Za-z_\-]{12,})/g,
];

export function sanitizeUntrustedInput(raw: unknown, maxLen = 1500): string {
  return String(raw ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

export function detectPromptInjectionAttempt(text: string): {
  suspicious: boolean;
  reasons: string[];
} {
  const clean = sanitizeUntrustedInput(text, 2000);
  const reasons: string[] = [];
  for (const [rx, label] of INJECTION_PATTERNS) {
    if (rx.test(clean)) reasons.push(label);
  }
  return { suspicious: reasons.length > 0, reasons };
}

export function wrapUntrustedBlock(label: string, content: string): string {
  const safeContent = sanitizeUntrustedInput(content, 2000).replace(/<\/?untrusted_data>/gi, '');
  return `<untrusted_data source="${label}">\n${safeContent}\n</untrusted_data>`;
}

export function sanitizeAiOutputText(text: unknown): string {
  let out = String(text ?? '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/\bon\w+\s*=/gi, '')
    .trim();

  for (const rx of SECRET_PATTERNS) {
    out = out.replace(rx, '[REDACTED]');
  }
  return out;
}
