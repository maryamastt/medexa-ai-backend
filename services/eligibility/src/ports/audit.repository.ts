import type {
  EligibilityRequest,
  EligibilityResponse,
} from "../application/contracts.js";


export interface AuditRepository {

  save(
    request: EligibilityRequest,
    response: EligibilityResponse
  ): Promise<void>;

}