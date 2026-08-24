import { Injectable } from '@nestjs/common';
import {
  ClaimSubmissionStatus,
  ScrubSeverity,
  type ClaimSubmission,
  type ScrubFinding,
} from '@prisma/client';
import { mapDbSeverityToApi } from '../../../common/claim-submission/status-mapping';
import { MOCK_REGISTER_VERSION } from '../constants/brvr.constants';
import type { ScrubResultDto } from '../dto/scrub-result.dto';

type FindingRow = ScrubFinding & { brvrRuleId: string };

function findingDto(finding: FindingRow): ScrubResultDto['blockers'][number] {
  return {
    ruleId: finding.brvrRuleId,
    severity: mapDbSeverityToApi(finding.severity),
    field: finding.element ? `${finding.object}.${finding.element}` : finding.object,
    message: finding.message,
    requiredFix: finding.fix,
    value: null,
  };
}

export function preSubmissionFindings(
  submission: ClaimSubmission & { scrubFindings: FindingRow[] },
): FindingRow[] {
  if (!submission.submittedAt) {
    return submission.scrubFindings;
  }
  const cutoff = submission.submittedAt.getTime();
  return submission.scrubFindings.filter((f) => f.createdAt.getTime() <= cutoff);
}

/** Reconstruct API Spec §5.7 ScrubResult from persisted rows (GET scrub). */
export function serializeScrubResult(
  submission: ClaimSubmission & { scrubFindings: FindingRow[] },
): ScrubResultDto {
  const findings = preSubmissionFindings(submission);
  const blockers = findings.filter((f) => f.severity === ScrubSeverity.Blocker);
  const warnings = findings.filter((f) => f.severity === ScrubSeverity.Warning);
  return {
    passed: blockers.length === 0,
    blockers: blockers.map(findingDto),
    warnings: warnings.map(findingDto),
    registerVersion: MOCK_REGISTER_VERSION,
    scrubbedAt: submission.updatedAt.toISOString(),
  };
}

@Injectable()
export class ScrubResultSerializer {
  serialize(submission: ClaimSubmission & { scrubFindings: FindingRow[] }): ScrubResultDto {
    return serializeScrubResult(submission);
  }
}

export { ClaimSubmissionStatus };
