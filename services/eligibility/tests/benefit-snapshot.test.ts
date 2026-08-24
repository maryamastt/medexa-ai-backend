import {describe, expect, it} from "vitest";
import {buildBenefitSnapshot} from "../src/domain/benefit-snapshot.js";

describe("benefit snapshot null semantics", () => {
  it("missing money values remain null", () => {
    expect(buildBenefitSnapshot({}, "Radiology", "PAYER-REF")).toEqual({
      category: "Radiology",
      covered: false,
      copayAed: null,
      coinsurancePct: null,
      limitAed: null,
      remainingAed: null,
      note: "Payer benefit snapshot",
      sourceReference: "PAYER-REF",
    });
  });

  it("explicit zero remains zero", () => {
    const value = buildBenefitSnapshot(
      {covered: true, copay_amount: 0, coinsurance_percentage: 0, annual_limit: 0, remaining_amount: 0},
      "general",
      "PAYER-REF",
    );
    expect(value.copayAed).toBe(0);
    expect(value.coinsurancePct).toBe(0);
    expect(value.limitAed).toBe(0);
    expect(value.remainingAed).toBe(0);
  });
});
