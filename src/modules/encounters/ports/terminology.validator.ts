import { Injectable } from '@nestjs/common';
import { validationFailed } from '../common/api-error';

/**
 * WP-27 port — terminology / code-set validation (ICD, CPT/DHA).
 * TEMPORARY stub: rejects empty codes only; real dictionaries arrive with WP-27/31.
 */
export abstract class TerminologyValidator {
  abstract assertDiagnosisCode(code: string): void;
  abstract assertActivityCode(code: string, codeSystem: string): void;
}

@Injectable()
export class StubTerminologyValidator extends TerminologyValidator {
  assertDiagnosisCode(code: string): void {
    if (!code?.trim()) {
      throw validationFailed('VALIDATION_FAILED: diagnosis code is required.', [
        { field: 'code', issue: 'INVALID_CODE' },
      ]);
    }
    // TEMPORARY: WP-27/31 dictionaries not loaded — non-empty codes accepted.
  }

  assertActivityCode(code: string, _codeSystem: string): void {
    if (!code?.trim()) {
      throw validationFailed('VALIDATION_FAILED: activity code is required.', [
        { field: 'code', issue: 'INVALID_CODE' },
      ]);
    }
    // TEMPORARY: WP-27/31 dictionaries not loaded — non-empty codes accepted.
  }
}
