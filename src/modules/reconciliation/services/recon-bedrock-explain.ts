import { Logger } from '@nestjs/common';

const log = new Logger('ReconBedrockExplain');

/**
 * Optional Bedrock explain stub — never mutates money / variance decisions.
 * No-ops unless RECON_BEDROCK_EXPLAIN=true.
 */
export async function maybeBedrockExplain(input: {
  decision: string;
  explanation: string;
  claimId?: string;
}): Promise<string | null> {
  if (process.env.RECON_BEDROCK_EXPLAIN !== 'true') return null;
  log.debug(
    `Bedrock explain stub (no-op): claim=${input.claimId ?? '?'} decision=${input.decision}`,
  );
  // ponytail: stub only — upgrade → Bedrock Gateway + de-id boundary when product enables it
  return null;
}
