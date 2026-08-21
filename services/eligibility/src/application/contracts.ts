import type {
  EligibilityOperationContract,
  EligibilityResultContract,
  PayerEligibilityResult,
  VisitEligibilityContext,
} from "../domain/eligibility.types.js";

export interface EligibilityPayerAdapter {
  lookup(payload: unknown, operationId: string, scenario: string): Promise<PayerEligibilityResult>;
}

export interface EligibilityVisitRepository {
  getVisit(tenantId: string, visitId: string): Promise<VisitEligibilityContext | null>;
}

export interface ExecuteEligibilityInput {
  tenantId: string;
  visitId: string;
  actorId: string;
  scenario?: string | null;
  idempotencyKey?: string | null;
}

export interface ExecuteEligibilityUseCase {
  execute(input: ExecuteEligibilityInput): Promise<EligibilityOperationContract>;
}

export interface CurrentEligibilityUseCase {
  getCurrent(tenantId: string, visitId: string): Promise<EligibilityResultContract>;
}
