import type {
  AuditRepository,
} from "../ports/audit.repository.js";

import type {
  EligibilityRequest,
  EligibilityResponse,
} from "../application/contracts.js";


export class ConsoleAuditRepository
  implements AuditRepository {


  async save(
    request: EligibilityRequest,
    response: EligibilityResponse,
  ): Promise<void> {

    console.log(
      "[Eligibility Audit]",
      {
        patientId: request.patient.id,
        outcome: response.outcome,
        checkedAt: response.audit.checkedAt,
      },
    );
  }
}