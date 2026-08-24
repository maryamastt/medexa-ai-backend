import {
  ClaimSubmissionStatus,
  ScrubSeverity,
  type ClaimSubmission,
  type EclaimPayload,
  type Resubmission,
  type ScrubFinding,
} from '@prisma/client';
import {
  mapDbSeverityToApi,
  mapDbStatusToApi,
  SubmissionApiStatus,
} from '../../../common/claim-submission/status-mapping';
import { MOCK_SIGNING_ALGORITHM } from '../services/claim-signing.service';

export type SubmissionRow = ClaimSubmission & {
  scrubFindings: ScrubFinding[];
  eclaimPayloads: EclaimPayload[];
  resubmissions: Resubmission[];
};

function money(value: { toString(): string }): string {
  return Number(value.toString()).toFixed(2);
}

function latestPayload(row: SubmissionRow): EclaimPayload | undefined {
  return [...row.eclaimPayloads].sort(
    (a, b) => b.generatedAt.getTime() - a.generatedAt.getTime(),
  )[0];
}

function latestResubmission(row: SubmissionRow): Resubmission | undefined {
  return [...row.resubmissions].sort(
    (a, b) => b.submittedAt.getTime() - a.submittedAt.getTime(),
  )[0];
}

export function apiStatusForSubmission(row: SubmissionRow): SubmissionApiStatus {
  const hasBlocker = row.scrubFindings.some((f) => f.severity === ScrubSeverity.Blocker);
  const latest = latestResubmission(row);
  return mapDbStatusToApi({
    status: row.status,
    hasBlockerFinding: hasBlocker,
    latestResubmissionStatus: latest?.status ?? null,
  });
}

function rejectionSourcedFindings(row: SubmissionRow): ScrubFinding[] {
  if (!row.submittedAt) return [];
  const cutoff = row.submittedAt.getTime();
  return row.scrubFindings.filter((f) => f.createdAt.getTime() > cutoff);
}

function findingDict(finding: ScrubFinding) {
  return {
    ruleId: finding.brvrRuleId,
    severity: mapDbSeverityToApi(finding.severity),
    field: finding.element ? `${finding.object}.${finding.element}` : finding.object,
    message: finding.message,
    requiredFix: finding.fix,
    value: null,
  };
}

export function serializeClaimSubmission(row: SubmissionRow) {
  const payload = latestPayload(row);
  const apiStatus = apiStatusForSubmission(row);
  const rejectionFindings = rejectionSourcedFindings(row);

  return {
    id: row.id,
    case: row.caseId,
    claim_id: row.claimId,
    payer: row.payerId,
    tpa: row.tpaId,
    gross_aed: money(row.grossAed),
    patient_share_aed: money(row.patientShareAed),
    net_aed: money(row.netAed),
    status: row.status,
    apiStatus,
    scrub_flags: row.scrubFlags,
    disposition_flag: row.dispositionFlag,
    payment_reference: row.paymentReference,
    submitted_at: row.submittedAt?.toISOString() ?? null,
    acknowledged_at: row.acknowledgedAt?.toISOString() ?? null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    transactionReference: payload?.id ?? null,
    signature:
      payload?.signatureRef
        ? {
            signerLicenceId: payload.senderId,
            signedAt: payload.generatedAt.toISOString(),
            algorithm: MOCK_SIGNING_ALGORITHM,
          }
        : null,
    rejection:
      apiStatus === SubmissionApiStatus.REJECTED
        ? {
            rejectedAt: row.acknowledgedAt?.toISOString() ?? null,
            kind: 'FAILED_UPLOAD',
            findings: rejectionFindings.map(findingDict),
            rawReference: null,
          }
        : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function serializeSubmissionAttempts(row: SubmissionRow) {
  const payloads = [...row.eclaimPayloads].sort(
    (a, b) => a.generatedAt.getTime() - b.generatedAt.getTime(),
  );
  const resubs = [...row.resubmissions].sort(
    (a, b) => a.submittedAt.getTime() - b.submittedAt.getTime(),
  );

  return payloads.map((payload, index) => {
    const isLast = index === payloads.length - 1;
    const resub = index > 0 ? resubs[index - 1] : undefined;
    const attemptType = resub?.resubmissionType ?? 'ORIGINAL';
    const outcomeStatus = resub
      ? resub.status
      : isLast
        ? row.status
        : ClaimSubmissionStatus.Rejected;

    const isRejected =
      outcomeStatus === (resub ? resub.status : row.status) &&
      String(outcomeStatus) === 'Rejected';

    let rejection: Record<string, unknown> | null = null;
    if (isRejected) {
      const windowStart = payload.generatedAt.getTime();
      const windowEnd = payloads[index + 1]?.generatedAt.getTime();
      const findings = row.scrubFindings.filter((f) => {
        const t = f.createdAt.getTime();
        if (t <= windowStart) return false;
        if (windowEnd != null && t > windowEnd) return false;
        return true;
      });
      const rejectedAt = resub?.resolvedAt ?? row.acknowledgedAt;
      rejection = {
        rejectedAt: rejectedAt?.toISOString() ?? null,
        kind: 'FAILED_UPLOAD',
        findings: findings.map(findingDict),
        rawReference: null,
      };
    }

    const submittedAt = resub?.submittedAt ?? row.submittedAt;
    const outcome =
      String(outcomeStatus) === 'Acknowledged'
        ? 'SUBMITTED_ACKNOWLEDGED'
        : rejection
          ? 'REJECTED'
          : 'SUBMITTED';

    return {
      id: payload.id,
      attemptNumber: index + 1,
      type: attemptType,
      transactionReference: payload.id,
      dispositionFlag: row.dispositionFlag,
      submittedAt: submittedAt?.toISOString() ?? null,
      outcome,
      rejection,
      signature: payload.signatureRef
        ? {
            signerLicenceId: payload.senderId,
            signedAt: payload.generatedAt.toISOString(),
            algorithm: MOCK_SIGNING_ALGORITHM,
          }
        : null,
      correlationId: null,
    };
  });
}
