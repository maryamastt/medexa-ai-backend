import { Injectable } from '@nestjs/common';

export interface TokenizeResult {
  tokenizedText: string;
  /** Opaque token map for re-identification inside the trusted boundary only. */
  tokenMap: Record<string, string>;
}

/**
 * PHI never crosses the AI boundary in the clear.
 * All prompts to BedrockGateway must pass through this service first.
 */
@Injectable()
export class TokenizationService {
  /**
   * Skeleton: replace with production de-ID / tokenization pipeline.
   * Detect Emirates ID, names, phones, MRNs, etc. and replace with tokens.
   */
  tokenize(clearText: string): TokenizeResult {
    return {
      tokenizedText: clearText,
      tokenMap: {},
    };
  }

  reidentify(tokenizedText: string, tokenMap: Record<string, string>): string {
    let out = tokenizedText;
    for (const [token, value] of Object.entries(tokenMap)) {
      out = out.split(token).join(value);
    }
    return out;
  }
}
