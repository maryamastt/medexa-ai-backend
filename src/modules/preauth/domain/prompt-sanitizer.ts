/**
 * Prompt-injection hardening for free-text clinical content (IMPROVEMENTS #23).
 *
 * Retrieved playbook chunks are already treated as data. This layer neutralizes
 * common instruction-override patterns in unstructured note text before it is
 * passed to a model prompt or evidence bundle.
 */

const INJECTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi, label: 'ignore_instructions' },
  { pattern: /\bsystem\s*:\s*/gi, label: 'system_role' },
  { pattern: /\bassistant\s*:\s*/gi, label: 'assistant_role' },
  { pattern: /<\s*\/?\s*(system|assistant|user)\s*>/gi, label: 'role_markup' },
  { pattern: /you\s+are\s+now\s+/gi, label: 'role_reassignment' },
  { pattern: /disregard\s+(the\s+)?(policy|rules?|guardrails?)/gi, label: 'disregard_policy' },
];

export interface SanitizePromptInputResult {
  text: string;
  redactions: string[];
  sanitized: boolean;
}

export function sanitizePromptInput(text: string): SanitizePromptInputResult {
  if (!text?.trim()) {
    return { text: '', redactions: [], sanitized: false };
  }

  let out = text;
  const redactions: string[] = [];

  for (const { pattern, label } of INJECTION_PATTERNS) {
    if (pattern.test(out)) {
      redactions.push(label);
      out = out.replace(pattern, '[redacted-instruction]');
      pattern.lastIndex = 0;
    }
  }

  // Collapse excessive control characters that could break prompt structure.
  out = out.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');

  return {
    text: out.trim(),
    redactions,
    sanitized: redactions.length > 0,
  };
}

export function sanitizeEvidenceBundle(
  sources: ReadonlyArray<{ id: string; text: string }>,
): Array<{ id: string; text: string; redactions: string[] }> {
  return sources.map((source) => {
    const cleaned = sanitizePromptInput(source.text);
    return {
      id: source.id,
      text: cleaned.text,
      redactions: cleaned.redactions,
    };
  });
}
