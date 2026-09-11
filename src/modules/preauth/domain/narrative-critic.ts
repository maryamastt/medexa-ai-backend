/**
 * Pure critic gate — Haiku auditor must PASS before narrative persist.
 * Never changes requirement / payerDecision.
 */

export interface CriticVerdict {
  pass: boolean;
  reasons: string[];
  raw?: string;
}

export function parseCriticVerdict(text: string): CriticVerdict {
  const trimmed = text.trim();
  if (trimmed.startsWith('[stub]')) {
    // Stub Bedrock — fail-open for local/dev so pipeline remains usable
    return { pass: true, reasons: ['stub_pass'], raw: trimmed };
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { pass: false, reasons: ['critic_output_not_json'], raw: trimmed };
  }
  try {
    const raw = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    const verdict = String(raw.verdict ?? raw.status ?? '').toUpperCase();
    const reasons = Array.isArray(raw.reasons)
      ? raw.reasons.map(String)
      : raw.reason
        ? [String(raw.reason)]
        : [];
    if (verdict === 'PASS' || verdict === 'APPROVE' || verdict === 'OK') {
      return { pass: true, reasons, raw: trimmed };
    }
    return {
      pass: false,
      reasons: reasons.length ? reasons : ['critic_rejected'],
      raw: trimmed,
    };
  } catch {
    return { pass: false, reasons: ['critic_parse_error'], raw: trimmed };
  }
}

export function buildCriticPrompt(input: {
  procedureCode: string;
  diagnosisCodes: string[];
  layerReasons: string[];
  narrativeJson: string;
  clinicalFlags: string;
  /** Registry content hash — ties critic runs to a versioned template. */
  systemTemplate?: string;
}): string {
  const templateNote = input.systemTemplate
    ? `Prompt registry hash: ${input.systemTemplate}`
    : '';
  return [
    'You are a DHA prior-authorization auditor persona (classification only).',
    'Check if the draft medical necessity narrative is grounded and complete.',
    'Do NOT decide auth requirement. Do NOT invent clinical facts.',
    'Return ONLY JSON: {"verdict":"PASS"|"FAIL","reasons":["..."]}',
    'FAIL if narrative invents diagnoses, ignores cited rule reasons, or lacks prior-treatment when flags imply chronic care.',
    templateNote,
    '',
    `Procedure: ${input.procedureCode}`,
    `Diagnoses: ${input.diagnosisCodes.join(', ') || 'none'}`,
    `Rule reasons: ${input.layerReasons.join(' | ') || 'none'}`,
    `Clinical flags: ${input.clinicalFlags}`,
    'Draft narrative JSON:',
    input.narrativeJson,
  ].join('\n');
}
