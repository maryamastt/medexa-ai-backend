import { Injectable } from '@nestjs/common';
import { validationFailed } from '../common/api-error';

/**
 * WP-27 port — terminology / code-set validation (ICD, CPT/DHA).
 * TEMPORARY stub: rejects empty codes only; real dictionaries arrive with WP-27/31.
 */
export abstract class TerminologyValidator {
  abstract assertDiagnosisCode(code: string, field?: string): Promise<void>;
  abstract assertActivityCode(code: string, codeSystem: string, field?: string): Promise<void>;
  abstract assertFacility(code: string, tenantId: string, field?: string): Promise<void>;
  abstract assertClinician(code: string, tenantId: string, field?: string): Promise<void>;
}

@Injectable()
export class StubTerminologyValidator extends TerminologyValidator {
  async assertDiagnosisCode(code: string): Promise<void> {
    if (!code?.trim()) {
      throw validationFailed('VALIDATION_FAILED: diagnosis code is required.', [
        { field: 'code', issue: 'INVALID_CODE' },
      ]);
    }
    // TEMPORARY: WP-27/31 dictionaries not loaded — non-empty codes accepted.
  }

  async assertActivityCode(code: string, _codeSystem: string): Promise<void> {
    if (!code?.trim()) {
      throw validationFailed('VALIDATION_FAILED: activity code is required.', [
        { field: 'code', issue: 'INVALID_CODE' },
      ]);
    }
    // TEMPORARY: WP-27/31 dictionaries not loaded — non-empty codes accepted.
  }

  async assertFacility(code: string): Promise<void> {
    if (!code?.trim()) throw validationFailed('VALIDATION_FAILED: facility is required.');
  }

  async assertClinician(code: string): Promise<void> {
    if (!code?.trim()) throw validationFailed('VALIDATION_FAILED: clinician is required.');
  }
}
