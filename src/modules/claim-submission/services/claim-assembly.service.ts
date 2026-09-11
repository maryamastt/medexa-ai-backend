import { Injectable } from '@nestjs/common';
import { ClaimSubmissionStatus, type ClaimSubmission } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { appendAuditEvent } from '../../../fhir/services/audit-event-append';
import { caseToFhirClaim } from '../mappers/claim-mapper';
import { ClaimAssemblyBlockedException } from '../exceptions/claim-assembly-blocked.exception';
import { EligibilityGateException } from '../exceptions/eligibility-gate.exception';
import {
  assertCaseApproved,
  assertCaseEligibilityVerified,
  collectUpstreamBlockers,
  EligibilityGateError,
} from './assembly-gates';
import type { XmlCaseContext } from './claim-submission-xml.service';
import { validateClaimOrRaise, type ClaimValidationError } from '../validation/claim-validator';

const CASE_INCLUDE = {
  tenant: true,
  payer: true,
  patient: true,
  encounter: true,
  coverage: { include: { tpa: true } },
  visit: true,
  diagnoses: { orderBy: { ordinal: 'asc' as const } },
  serviceLines: { include: { observations: true } },
  documentationQueries: true,
} as const;

@Injectable()
export class ClaimAssemblyService {
  constructor(private readonly prisma: PrismaService) {}

  async loadCaseContext(caseId: string, tenantId?: string): Promise<XmlCaseContext> {
    // First, try to find the case by ID only (without tenant filter)
    // This ensures we can retrieve the case even if the tenant context is incorrect
    const caseRow = await this.prisma.case.findFirstOrThrow({
      where: { id: caseId },
      include: CASE_INCLUDE,
    });
    
    // If a tenantId was provided, validate it matches the case's actual tenantId
    // Log a warning if there's a mismatch, but proceed with the case's actual tenantId
    if (tenantId && caseRow.tenantId !== tenantId) {
      console.warn(
        `Tenant context mismatch for case ${caseId}: requested tenantId=${tenantId}, actual tenantId=${caseRow.tenantId}. Using actual tenantId for operation.`,
      );
    }
    
    return caseRow as XmlCaseContext;
  }

  assertClaimSubmissionEligibility(caseRow: XmlCaseContext): void {
    try {
      assertCaseEligibilityVerified(caseRow);
    } catch (err) {
      if (err instanceof EligibilityGateError) {
        throw new EligibilityGateException(err.currentState);
      }
      throw err;
    }
  }

  buildCanonicalClaim(caseRow: XmlCaseContext): Record<string, unknown> {
    const claim = caseToFhirClaim(caseRow);
    try {
      validateClaimOrRaise(claim);
    } catch (errors) {
      const validationErrors = errors as ClaimValidationError[];
      throw new ClaimAssemblyBlockedException(
        validationErrors.map((e) => `VALIDATION_FAILED: ${e.path}: ${e.message}`),
      );
    }
    return claim;
  }

  previewClaimSubmission(caseRow: XmlCaseContext): Record<string, unknown> {
    const blockers = collectUpstreamBlockers(caseRow);
    if (blockers.length) {
      throw new ClaimAssemblyBlockedException(blockers);
    }
    return this.buildCanonicalClaim(caseRow);
  }

  submissionFields(caseRow: XmlCaseContext) {
    const net = caseRow.serviceLines.reduce(
      (sum, line) => sum + Number(line.netAed.toString()),
      0,
    );
    return {
      tenantId: caseRow.tenantId,
      caseId: caseRow.id,
      claimId: caseRow.caseRef,
      payerId: caseRow.payerId,
      tpaId: caseRow.coverage?.tpaId ?? null,
      grossAed: net,
      netAed: net,
      status: ClaimSubmissionStatus.Scrubbing,
    };
  }

  async assembleClaimSubmission(
    caseId: string,
    actor = 'system',
    tenantId?: string,
  ): Promise<ClaimSubmission> {
    const caseRow = await this.loadCaseContext(caseId, tenantId);

    this.assertClaimSubmissionEligibility(caseRow);

    const approvalBlockers = assertCaseApproved(caseRow);
    if (approvalBlockers.length) {
      await this.audit(caseRow, 'CLAIM_SCRUB_BLOCKED', approvalBlockers.join('; '), actor);
      throw new ClaimAssemblyBlockedException(approvalBlockers);
    }

    const blockers = collectUpstreamBlockers(caseRow);
    if (blockers.length) {
      await this.audit(caseRow, 'CLAIM_SCRUB_BLOCKED', blockers.join('; '), actor);
      throw new ClaimAssemblyBlockedException(blockers);
    }

    this.buildCanonicalClaim(caseRow);

    const existing = await this.prisma.claimSubmission.findFirst({
      where: {
        tenantId: caseRow.tenantId,
        caseId: caseRow.id,
        status: ClaimSubmissionStatus.Scrubbing,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) return existing;

    const submission = await this.prisma.claimSubmission.create({
      data: this.submissionFields(caseRow),
    });

    await this.audit(
      caseRow,
      'CLAIM_ASSEMBLED',
      `claim_submission ${submission.id} assembled for ${caseRow.caseRef}`,
      actor,
    );

    return submission;
  }

  async latestSubmission(caseId: string, tenantId?: string) {
    const submission = await this.prisma.claimSubmission.findFirst({
      where: { caseId },
      orderBy: { createdAt: 'desc' },
      include: {
        scrubFindings: true,
        eclaimPayloads: { orderBy: { generatedAt: 'asc' } },
        resubmissions: { orderBy: { submittedAt: 'asc' } },
        payer: true,
        tpa: true,
      },
    });
    
    // If a tenantId was provided, validate it matches the submission's actual tenantId
    if (tenantId && submission && submission.tenantId !== tenantId) {
      console.warn(
        `Tenant context mismatch for submission of case ${caseId}: requested tenantId=${tenantId}, actual tenantId=${submission.tenantId}. Using actual tenantId for operation.`,
      );
    }
    
    return submission;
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
      // audit must not break pipeline
    }
  }
}
