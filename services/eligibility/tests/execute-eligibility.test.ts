import { describe, expect, it } from "vitest";

import { ExecuteEligibilityUseCase } from "../src/application/execute-eligibility.usecase.js";

import { MockPayerAdapter } from "../src/adapters/mock-payer.adapter.js";
import { InMemoryCoverageRepository } from "../src/adapters/in-memory-coverage.repository.js";
import { InMemoryBenefitRepository } from "../src/adapters/in-memory-benefit.repository.js";
import { ConsoleAuditRepository } from "../src/adapters/console-audit.repository.js";


describe("Execute Eligibility Use Case", () => {

  it("returns eligible outcome for valid patient coverage", async () => {

    const useCase =
      new ExecuteEligibilityUseCase(
        new InMemoryCoverageRepository(),
        new InMemoryBenefitRepository(),
        new MockPayerAdapter(),
        new ConsoleAuditRepository(),
      );


    const response =
      await useCase.execute({

        tenantId: "eligibility-qa",

        patient: {
          id: "PAT-001",
          fullName: "Synthetic Eligibility Patient",
          dateOfBirth: "1991-01-01",
          gender: "MALE",
        },

        coverage: {
          memberId: "MEM-123",
          payerId: "DHA",
        },

        service: {
          code: "99213",
          date: "2026-08-21",
          description: "Office visit",
        },

      });


    expect(response.outcome)
      .toBe("ELIGIBLE");


    expect(response.score.total)
      .toBeGreaterThan(0);


    expect(response.benefits.length)
      .toBeGreaterThan(0);


    expect(response.audit.checkedAt)
      .toBeDefined();

  });

});