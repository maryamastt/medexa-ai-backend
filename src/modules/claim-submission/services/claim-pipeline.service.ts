import { Injectable } from '@nestjs/common';
import {
  CaseSubmissionStatus,
  ClaimSubmissionStatus,
  EclaimTransactionType,
  PreAuthDecision,
  ResubmissionStatus,
  ResubmissionType,
  ScrubSeverity,
  type ClaimSubmission,
  type Resubmission,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { appendAuditEvent } from '../../../fhir/services/audit-event-append';
import { ClaimAssemblyBlockedException } from '../exceptions/claim-assembly-blocked.exception';
import { ClaimScrubBlockedException } from '../exceptions/claim-scrub-blocked.exception';
import { notFoundError } from '../common/api-error';
import { collectUpstreamBlockers } from './assembly-gates';
import { ClaimAssemblyService } from './claim-assembly.service';
import { BrvrScrubService } from './brvr-scrub.service';
import {
  receiverIdForCase,
  renderClaimSubmissionXml,
  submissionFieldsFromCase,
  type XmlCaseContext,
} from './claim-submission-xml.service';
import { signClaimSubmissionXml } from './claim-signing.service';
import {
  pollAcknowledgement,
  pollRejection,
  uploadTransaction,
} from './edch-transport';
import type { SubmissionRow } from '../serializers/submission.serializer';

const REJECTION_ESCALATION_THRESHOLD = 2;

export type ResubmitInput = {
  resubmissionType?: string;
  comment?: string;
  attachmentDocumentId?: string;
};

@Injectable()
export class ClaimPipelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assembly: ClaimAssemblyService,
    private readonly scrub: BrvrScrubService,
  ) {}

  async loadSubmissionRow(caseId: string, tenantId?: string): Promise<SubmissionRow | null> {
    return (await this.assembly.latestSubmission(caseId, tenantId)) as SubmissionRow | null;
  }

  async submitClaimSubmission(
    caseId: string,
    actor = 'system',
    tenantId?: string,
  ): Promise<ClaimSubmission> {
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    this.assembly.assertClaimSubmissionEligibility(caseRow);

    const existing = await this.assembly.latestSubmission(caseId, tenantId);
    if (existing && existing.status !== ClaimSubmissionStatus.Scrubbing) {
      throw new ClaimAssemblyBlockedException([
        `INVALID_STATE_TRANSITION: Claim ${existing.claimId} has already been submitted (status=${existing.status}).`,
      ]);
    }

    const assembled = await this.assembly.assembleClaimSubmission(caseId, actor, tenantId);
    const scrubResult = await this.scrub.runScrub(assembled.id, actor);
    if (!scrubResult.passed) {
      throw new ClaimScrubBlockedException(scrubResult);
    }

    return this.transmit(caseRow, assembled, actor);
  }

  async captureAcknowledgement(
    caseId: string,
    actor = 'system',
    tenantId?: string,
  ): Promise<ClaimSubmission> {
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    const submission = await this.requireSubmission(caseId, tenantId);
    const pendingResub = this.pendingResubmission(submission);

    if (pendingResub) {
      if (pendingResub.status === ResubmissionStatus.Acknowledged) {
        return submission;
      }
      if (pendingResub.status !== ResubmissionStatus.Submitted) {
        throw new ClaimAssemblyBlockedException([
          `INVALID_STATE_TRANSITION: Claim is not awaiting acknowledgement (resubmission status=${pendingResub.status}).`,
        ]);
      }
    } else {
      if (submission.status === ClaimSubmissionStatus.Acknowledged) {
        return submission;
      }
      if (submission.status !== ClaimSubmissionStatus.Submitted) {
        throw new ClaimAssemblyBlockedException([
          `INVALID_STATE_TRANSITION: Claim is not awaiting acknowledgement (status=${submission.status}).`,
        ]);
      }
    }

    const ack = pollAcknowledgement(this.latestPayload(submission).id);

    if (pendingResub) {
      await this.prisma.resubmission.update({
        where: { id: pendingResub.id },
        data: { status: ResubmissionStatus.Acknowledged, resolvedAt: ack.timestamp },
      });
      await this.prisma.claimSubmission.update({
        where: { id: submission.id },
        data: {
          status: ClaimSubmissionStatus.Acknowledged,
          acknowledgedAt: ack.timestamp,
        },
      });
    } else {
      await this.prisma.claimSubmission.update({
        where: { id: submission.id },
        data: {
          status: ClaimSubmissionStatus.Acknowledged,
          acknowledgedAt: ack.timestamp,
        },
      });
    }

    await this.audit(
      caseRow,
      'CLAIM_ACKNOWLEDGED',
      `claim_submission ${submission.id} acknowledged (ref=${ack.transactionReference})` +
        (pendingResub ? ` [resubmission ${pendingResub.id}]` : ''),
      actor,
    );
    await this.syncCase(caseRow.id, CaseSubmissionStatus.Acknowledged);
    return this.requireSubmission(caseId, tenantId);
  }

  async captureRejection(
    caseId: string,
    actor = 'system',
    tenantId?: string,
  ): Promise<ClaimSubmission> {
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    const submission = await this.requireSubmission(caseId, tenantId);
    const pendingResub = this.pendingResubmission(submission);

    if (pendingResub) {
      if (pendingResub.status === ResubmissionStatus.Rejected) {
        return submission;
      }
      if (pendingResub.status !== ResubmissionStatus.Submitted) {
        throw new ClaimAssemblyBlockedException([
          `INVALID_STATE_TRANSITION: Claim is not awaiting an acknowledgement/rejection (resubmission status=${pendingResub.status}).`,
        ]);
      }
    } else {
      if (submission.status === ClaimSubmissionStatus.Rejected) {
        return submission;
      }
      if (submission.status !== ClaimSubmissionStatus.Submitted) {
        throw new ClaimAssemblyBlockedException([
          `INVALID_STATE_TRANSITION: Claim is not awaiting an acknowledgement/rejection (status=${submission.status}).`,
        ]);
      }
    }

    const rejection = pollRejection(this.latestPayload(submission).id);
    await this.scrub.ensureMockBrvrRules();
    await this.prisma.scrubFinding.createMany({
      data: rejection.errors.map((error) => ({
        tenantId: caseRow.tenantId,
        claimSubmissionId: submission.id,
        brvrRuleId: error.ruleId,
        object: error.object,
        element: error.element,
        message: error.message,
        severity: ScrubSeverity.Blocker,
        fix: error.suggestedFix,
      })),
    });

    if (pendingResub) {
      await this.prisma.resubmission.update({
        where: { id: pendingResub.id },
        data: { status: ResubmissionStatus.Rejected, resolvedAt: rejection.timestamp },
      });
    } else {
      await this.prisma.claimSubmission.update({
        where: { id: submission.id },
        data: {
          status: ClaimSubmissionStatus.Rejected,
          acknowledgedAt: rejection.timestamp,
        },
      });
    }

    await this.audit(
      caseRow,
      'CLAIM_REJECTED',
      `claim_submission ${submission.id} rejected (${rejection.errors.length} finding(s); ref=${rejection.transactionReference})` +
        (pendingResub ? ` [resubmission ${pendingResub.id}]` : ''),
      actor,
    );
    await this.syncCase(caseRow.id, CaseSubmissionStatus.Rejected);
    await this.maybeEscalate(caseRow, actor);
    return this.requireSubmission(caseId, tenantId);
  }

  async resubmitClaimSubmission(
    caseId: string,
    input: ResubmitInput,
    actor = 'system',
    tenantId?: string,
  ): Promise<Resubmission> {
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    this.assembly.assertClaimSubmissionEligibility(caseRow);

    const comment = input.comment?.trim() ?? '';
    if (!comment) {
      throw new ClaimAssemblyBlockedException([
        'VALIDATION_FAILED: comment is required for a resubmission.',
      ]);
    }
    if (
      !input.resubmissionType ||
      !Object.values(ResubmissionType).includes(input.resubmissionType as ResubmissionType)
    ) {
      throw new ClaimAssemblyBlockedException([
        `VALIDATION_FAILED: resubmissionType must be one of ${Object.values(ResubmissionType).join(', ')}.`,
      ]);
    }
    const resubmissionType = input.resubmissionType as ResubmissionType;

    const submission = await this.requireResubmittable(caseId, tenantId);
    await this.reassembleForResubmission(caseRow, submission);

    const scrubResult = await this.scrub.runScrub(submission.id, actor);
    if (!scrubResult.passed) {
      throw new ClaimScrubBlockedException(scrubResult);
    }

    const attachmentS3Key = input.attachmentDocumentId
      ? `eclaim/${caseRow.tenantId}/${submission.id}/resubmission-attachment-${randomUUID()}.pdf`
      : null;

    const xmlFields = submissionFieldsFromCase(caseRow, submission);
    const xml = renderClaimSubmissionXml(caseRow, xmlFields, {
      resubmissionType,
      comment,
      attachmentS3Key,
    });
    const signature = signClaimSubmissionXml(xml, caseRow.tenant.facilityLicense ?? '');
    await this.audit(
      caseRow,
      'CLAIM_SIGNED',
      `claim_submission ${submission.id} resubmission signed (ref=${signature.reference}).`,
      actor,
    );

    uploadTransaction(xml);
    await this.prisma.eclaimPayload.create({
      data: {
        tenantId: caseRow.tenantId,
        claimSubmissionId: submission.id,
        transactionType: EclaimTransactionType.Claim_Submission,
        senderId: caseRow.tenant.facilityLicense ?? '',
        receiverId: receiverIdForCase(caseRow, xmlFields),
        payerId: caseRow.payer.payerCode,
        xmlS3Key: this.mockXmlS3Key(caseRow, submission.id),
        signatureRef: signature.reference,
      },
    });

    const resubmission = await this.prisma.resubmission.create({
      data: {
        tenantId: caseRow.tenantId,
        caseId: caseRow.id,
        claimSubmissionId: submission.id,
        status: ResubmissionStatus.Submitted,
        correctedDecision: PreAuthDecision.Approve,
        resubmissionType,
        comment,
        attachmentS3Key,
      },
    });

    await this.audit(
      caseRow,
      'RESUBMISSION',
      `claim_submission ${submission.id} resubmitted as resubmission ${resubmission.id} (type=${resubmissionType})`,
      actor,
    );
    await this.syncCase(caseRow.id, CaseSubmissionStatus.Submitted);
    return resubmission;
  }

  private async transmit(
    caseRow: XmlCaseContext,
    submission: ClaimSubmission,
    actor: string,
  ): Promise<ClaimSubmission> {
    const xmlFields = submissionFieldsFromCase(caseRow, submission);
    const xml = renderClaimSubmissionXml(caseRow, xmlFields);
    const signature = signClaimSubmissionXml(xml, caseRow.tenant.facilityLicense ?? '');
    await this.audit(
      caseRow,
      'CLAIM_SIGNED',
      `claim_submission ${submission.id} signed (ref=${signature.reference}).`,
      actor,
    );

    uploadTransaction(xml);
    const payload = await this.prisma.eclaimPayload.create({
      data: {
        tenantId: caseRow.tenantId,
        claimSubmissionId: submission.id,
        transactionType: EclaimTransactionType.Claim_Submission,
        senderId: caseRow.tenant.facilityLicense ?? '',
        receiverId: receiverIdForCase(caseRow, xmlFields),
        payerId: caseRow.payer.payerCode,
        xmlS3Key: this.mockXmlS3Key(caseRow, submission.id),
        signatureRef: signature.reference,
      },
    });

    const submitted = await this.prisma.claimSubmission.update({
      where: { id: submission.id },
      data: { status: ClaimSubmissionStatus.Submitted, submittedAt: new Date() },
    });

    await this.audit(
      caseRow,
      'CLAIM_SUBMITTED',
      `claim_submission ${submitted.id} transmitted as eclaim_payload ${payload.id}`,
      actor,
    );
    await this.syncCase(caseRow.id, CaseSubmissionStatus.Submitted);
    return submitted;
  }

  private async reassembleForResubmission(
    caseRow: XmlCaseContext,
    submission: ClaimSubmission,
  ): Promise<void> {
    const blockers = collectUpstreamBlockers(caseRow);
    if (blockers.length) {
      throw new ClaimAssemblyBlockedException(blockers);
    }
    this.assembly.buildCanonicalClaim(caseRow);
    const net = caseRow.serviceLines.reduce(
      (sum, line) => sum + Number(line.netAed.toString()),
      0,
    );
    await this.prisma.claimSubmission.update({
      where: { id: submission.id },
      data: { grossAed: net, netAed: net },
    });
    Object.assign(submission, { grossAed: net, netAed: net });
  }

  private async requireResubmittable(caseId: string, tenantId?: string): Promise<ClaimSubmission> {
    const submission = await this.requireSubmission(caseId, tenantId);
    if (submission.status !== ClaimSubmissionStatus.Rejected) {
      throw new ClaimAssemblyBlockedException([
        `INVALID_STATE_TRANSITION: Claim is not in a resubmittable state (status=${submission.status}).`,
      ]);
    }
    const pending = this.latestResubmission(submission);
    if (pending && pending.status !== ResubmissionStatus.Rejected) {
      throw new ClaimAssemblyBlockedException([
        `INVALID_STATE_TRANSITION: Claim is not in a resubmittable state (latest resubmission status=${pending.status}).`,
      ]);
    }
    return submission;
  }

  private async requireSubmission(caseId: string, tenantId?: string): Promise<SubmissionRow> {
    const submission = await this.loadSubmissionRow(caseId, tenantId);
    if (!submission) {
      throw notFoundError('No claim submission for this case yet.');
    }
    return submission;
  }

  private pendingResubmission(submission: SubmissionRow): Resubmission | undefined {
    if (submission.status !== ClaimSubmissionStatus.Rejected) return undefined;
    return this.latestResubmission(submission);
  }

  private latestResubmission(submission: SubmissionRow): Resubmission | undefined {
    return [...submission.resubmissions].sort(
      (a, b) => b.submittedAt.getTime() - a.submittedAt.getTime(),
    )[0];
  }

  private latestPayload(submission: SubmissionRow) {
    const payload = [...submission.eclaimPayloads].sort(
      (a, b) => b.generatedAt.getTime() - a.generatedAt.getTime(),
    )[0];
    if (!payload) {
      throw new ClaimAssemblyBlockedException([
        'INVALID_STATE_TRANSITION: Submitted claim has no transmitted eclaim_payload to correlate.',
      ]);
    }
    return payload;
  }

  private mockXmlS3Key(caseRow: XmlCaseContext, submissionId: string): string {
    return `eclaim/${caseRow.tenantId}/${submissionId}/claim-submission-${randomUUID()}.xml`;
  }

  private async syncCase(caseId: string, submissionStatus: CaseSubmissionStatus): Promise<void> {
    await this.prisma.case.update({ where: { id: caseId }, data: { submissionStatus } });
  }

  private async maybeEscalate(caseRow: XmlCaseContext, actor: string): Promise<void> {
    const submission = await this.loadSubmissionRow(caseRow.id, caseRow.tenantId);
    if (!submission) return;
    let count = submission.status === ClaimSubmissionStatus.Rejected ? 1 : 0;
    count += submission.resubmissions.filter((r) => r.status === ResubmissionStatus.Rejected)
      .length;
    if (count < REJECTION_ESCALATION_THRESHOLD) return;
    await this.audit(
      caseRow,
      'CLAIM_REJECTION_ESCALATED',
      `Repeated DHPO technical rejection (${count} >= ${REJECTION_ESCALATION_THRESHOLD}) — reviewer escalation required.`,
      actor,
    );
  }

  private async audit(
    caseRow: XmlCaseContext,
    action: string,
    detail: string,
    actor: string,
  ): Promise<void> {
    try {
      await appendAuditEvent(this.prisma, {
        tenantId: caseRow.tenantId,
        caseId: caseRow.id,
        action,
        actor,
        detail,
      });
    } catch {
      /* audit must not break pipeline */
    }
  }
}
