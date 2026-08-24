import type {
  EligibilityRequest,
  EligibilityResponse,
  EligibilityUseCase,
} from "./contracts.js";

import type {
  CoverageRepository,
} from "../ports/coverage.repository.js";

import type {
  BenefitRepository,
} from "../ports/benefit.repository.js";

import type {
  PayerAdapter,
} from "../ports/payer.adapter.js";

import type {
  AuditRepository,
} from "../ports/audit.repository.js";

import {
  EligibilityEngine,
} from "../domain/eligibility-engine.js";

import {
  buildBenefitSnapshot,
} from "../domain/benefit-snapshot.js";

export class ExecuteEligibilityUseCase
  implements EligibilityUseCase {

  constructor(
    private readonly coverageRepository: CoverageRepository,
    private readonly benefitRepository: BenefitRepository,
    private readonly payerAdapter: PayerAdapter,
    private readonly auditRepository: AuditRepository,
  ) {}


  async execute(
    request: EligibilityRequest,
  ): Promise<EligibilityResponse> {

    const coverage =
      await this.coverageRepository.findByPatientId(
        request.patient.id,
      );


    const payerResult =
      await this.payerAdapter.checkEligibility(
        request.coverage.memberId,
        request.service.code,
      );


    const benefits =
      await this.benefitRepository.getBenefits(
        request.coverage.memberId,
        request.service.code,
      );


    const evaluation =
      EligibilityEngine.evaluate(
        {
          registeredOn: request.service.date,
          requestedCptCode: request.service.code,
          patient: {
            fullName: request.patient.fullName ?? "",
            dateOfBirth: request.patient.dateOfBirth ?? null,
            gender: request.patient.gender ?? null,
          },
        },
        payerResult,
      );


    const readiness = evaluation.readiness;


    const response: EligibilityResponse = {
      outcome: evaluation.outcome,

      score: {
        membershipActive:
          readiness.factors.find(
            x => x.check === "MEMBERSHIP_ACTIVE",
          )?.weight ?? 0,

        coverageValid:
          readiness.factors.find(
            x => x.check === "COVERAGE_VALID_ON_SERVICE_DATE",
          )?.weight ?? 0,

        demographicMatch:
          readiness.factors.find(
            x => x.check === "DEMOGRAPHIC_MATCH",
          )?.weight ?? 0,

        procedureCovered:
          readiness.factors.find(
            x => x.check === "PROCEDURE_COVERED",
          )?.weight ?? 0,

        total: readiness.score,
      },

      benefits,

      audit: {
        checkedAt: new Date().toISOString(),
      },
    };


    await this.auditRepository.save(
      request,
      response,
    );


    return response;
  }
}