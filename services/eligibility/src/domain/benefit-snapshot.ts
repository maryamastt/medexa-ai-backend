import type {EligibilityBenefitSnapshot, PayerBenefitDetails} from "./eligibility.types.js";

function nullable<T>(value: T | null | undefined): T | null {
  return value === undefined ? null : value;
}

export function buildBenefitSnapshot(
  benefit: PayerBenefitDetails,
  category: string,
  payerReferenceId: string,
): EligibilityBenefitSnapshot {
  return {
    category: category || "general",
    covered: Boolean(benefit.covered ?? false),
    copayAed: nullable(benefit.copay_amount),
    coinsurancePct: nullable(benefit.coinsurance_percentage),
    limitAed: nullable(benefit.annual_limit),
    remainingAed: nullable(benefit.remaining_amount),
    note: "Payer benefit snapshot",
    sourceReference: typeof benefit.source_reference === "string" ? benefit.source_reference : payerReferenceId,
  };
}
