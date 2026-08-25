import { Injectable } from '@nestjs/common';

export interface TokenizeResult {
  tokenizedText: string;
  /** Opaque token map for re-identification inside the trusted boundary only. */
  tokenMap: Record<string, string>;
}

const EMIRATES_ID_RE =
  /\b784[-\s]?\d{4}[-\s]?\d{7}[-\s]?\d\b|\b784\d{12}\b/g;
const MEMBER_ID_RE =
  /\b(?:member[_\s-]?id|membership[_\s-]?(?:no|number|id)|policy[_\s-]?(?:no|number))\s*[=:#]?\s*[A-Za-z0-9\-/]{4,}\b/gi;
/** Name-like: two+ Capitalized tokens (avoid over-matching CPT codes). */
const NAME_LIKE_RE =
  /\b([A-Z][a-z]{1,30}(?:\s+[A-Z][a-z]{1,30}){1,4})\b/g;

/**
 * PHI never crosses the AI boundary in the clear.
 * All prompts to BedrockGateway must pass through this service first.
 * Regex tokenization only — no KMS required.
 */
@Injectable()
export class TokenizationService {
  tokenize(clearText: string): TokenizeResult {
    const tokenMap: Record<string, string> = {};
    let counter = 0;
    const replace = (value: string, kind: string): string => {
      const existing = Object.entries(tokenMap).find(([, v]) => v === value);
      if (existing) return existing[0];
      counter += 1;
      const token = `[${kind}_${counter}]`;
      tokenMap[token] = value;
      return token;
    };

    let out = clearText;
    out = out.replace(EMIRATES_ID_RE, (m) => replace(m, 'EID'));
    out = out.replace(MEMBER_ID_RE, (m) => replace(m, 'MEMBER'));
    out = out.replace(NAME_LIKE_RE, (m) => {
      // Skip common non-name tokens
      if (/^(Claude|Sonnet|Haiku|Bedrock|Medexa|Daman|Insurance)$/i.test(m)) {
        return m;
      }
      return replace(m, 'NAME');
    });

    return { tokenizedText: out, tokenMap };
  }

  reidentify(tokenizedText: string, tokenMap: Record<string, string>): string {
    let out = tokenizedText;
    for (const [token, value] of Object.entries(tokenMap)) {
      out = out.split(token).join(value);
    }
    return out;
  }
}
