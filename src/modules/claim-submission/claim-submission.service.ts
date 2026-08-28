import { Injectable, Inject, Optional, forwardRef } from '@nestjs/common';
import { ClaimAssemblyService } from './services/claim-assembly.service';
import { BrvrScrubService } from './services/brvr-scrub.service';
import {
  ClaimSubmissionXmlService,
  renderClaimSubmissionXml,
  submissionFieldsFromCase,
  type SubmissionXmlFields,
} from './services/claim-submission-xml.service';
import { ClaimSigningService, type ClaimSignature } from './services/claim-signing.service';
import { ClaimPipelineService, type ResubmitInput } from './services/claim-pipeline.service';
import { serializeScrubResult } from './serializers/scrub-result.serializer';
import { ClaimAssemblyBlockedException } from './exceptions/claim-assembly-blocked.exception';
import { notFoundError } from './common/api-error';
import { collectUpstreamBlockers, openDocumentationQueryBlockers } from './services/assembly-gates';
import type { ScrubResultDto } from './dto/scrub-result.dto';
import {
  serializeClaimSubmission,
  serializeSubmissionAttempts,
  type SubmissionRow,
} from './serializers/submission.serializer';
import { DemoRunService } from '../demo_run/demo-run.service';

export interface PreviewXmlResult {
  xml: string;
  submission: SubmissionXmlFields;
  generatedAt: Date;
}

@Injectable()
export class ClaimSubmissionService {
  constructor(
    private readonly assembly: ClaimAssemblyService,
    private readonly scrub: BrvrScrubService,
    private readonly xml: ClaimSubmissionXmlService,
    private readonly signing: ClaimSigningService,
    private readonly pipeline: ClaimPipelineService,
    @Optional() @Inject(forwardRef(() => DemoRunService)) private readonly demoRun?: DemoRunService,
  ) {}

  status() {
    return {
      module: 'claim-submission',
      status: 'active',
      workPackages: ['WP-71', 'WP-72', 'WP-73', 'WP-74', 'WP-75', 'WP-76', 'WP-77', 'WP-78'],
    };
  }

  async getScrubResult(caseId: string, tenantId?: string): Promise<ScrubResultDto> {
    const submission = await this.assembly.latestSubmission(caseId, tenantId);
    if (!submission) {
      throw notFoundError('No claim submission for this case yet.');
    }
    return serializeScrubResult(submission);
  }

  async runScrub(caseId: string, actor = 'system', tenantId?: string): Promise<ScrubResultDto> {
    const submission = await this.assembly.latestSubmission(caseId, tenantId);
    if (!submission) {
      throw notFoundError(
        'No claim submission for this case yet. Assemble it first (POST .../submission).',
      );
    }

    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    const queryBlockers = openDocumentationQueryBlockers(caseRow);
    if (queryBlockers.length) {
      throw new ClaimAssemblyBlockedException(queryBlockers);
    }

    return this.scrub.runScrub(submission.id, actor);
  }

  assemble(caseId: string, actor = 'system', tenantId?: string) {
    return this.assembly.assembleClaimSubmission(caseId, actor, tenantId);
  }

  previewCanonicalClaim(caseId: string, tenantId?: string) {
    return this.assembly.loadCaseContext(caseId, tenantId).then((caseRow) =>
      this.assembly.previewClaimSubmission(caseRow),
    );
  }

  async previewClaimSubmissionXml(caseId: string, tenantId?: string): Promise<PreviewXmlResult> {
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    const blockers = collectUpstreamBlockers(caseRow);
    if (blockers.length) {
      throw new ClaimAssemblyBlockedException(blockers);
    }
    this.assembly.buildCanonicalClaim(caseRow);

    const existing = await this.assembly.latestSubmission(caseId, tenantId);
    const submission = submissionFieldsFromCase(caseRow, existing);
    const generatedAt = new Date();
    const xml = renderClaimSubmissionXml(caseRow, submission, null, generatedAt);
    return { xml, submission, generatedAt };
  }

  async signClaimSubmission(
    caseId: string,
    tenantId?: string,
  ): Promise<{ xml: string; signature: ClaimSignature; submission: SubmissionXmlFields }> {
    const { xml, submission } = await this.previewClaimSubmissionXml(caseId, tenantId);
    const caseRow = await this.assembly.loadCaseContext(caseId, tenantId);
    const signature = this.signing.signClaimSubmissionXml(
      xml,
      caseRow.tenant.facilityLicense ?? '',
    );
    return { xml, signature, submission };
  }

  async getSubmission(caseId: string, tenantId?: string) {
    const row = await this.requireSubmissionRow(caseId, tenantId);
    return serializeClaimSubmission(row);
  }

  async submit(caseId: string, actor = 'system', tenantId?: string) {
    await this.pipeline.submitClaimSubmission(caseId, actor, tenantId);
    const row = await this.requireSubmissionRow(caseId, tenantId);
    return {
      operationId: cryptoRandom(),
      status: 'SUCCEEDED' as const,
      resource: `/api/v1/cases/${caseId}/submission`,
      statusUrl: null,
      submittedAt: row.submittedAt?.toISOString() ?? new Date().toISOString(),
      result: serializeClaimSubmission(row),
    };
  }

  async resubmit(caseId: string, input: ResubmitInput, actor = 'system', tenantId?: string) {
    const resubmission = await this.pipeline.resubmitClaimSubmission(
      caseId,
      input,
      actor,
      tenantId,
    );
    const row = await this.requireSubmissionRow(caseId, tenantId);
    return {
      operationId: cryptoRandom(),
      status: 'SUCCEEDED' as const,
      resource: `/api/v1/cases/${caseId}/submission/resubmit`,
      statusUrl: null,
      submittedAt: resubmission.submittedAt.toISOString(),
      result: serializeClaimSubmission(row),
    };
  }

  async getAttempts(caseId: string, tenantId?: string) {
    const row = await this.pipeline.loadSubmissionRow(caseId, tenantId);
    return { data: row ? serializeSubmissionAttempts(row) : [] };
  }

  async captureAcknowledgement(caseId: string, actor = 'system', tenantId?: string) {
    const result = await this.pipeline.captureAcknowledgement(caseId, actor, tenantId);
    await this.demoRun?.onClaimAcknowledged(caseId, tenantId);
    return result;
  }

  captureRejection(caseId: string, actor = 'system', tenantId?: string) {
    return this.pipeline.captureRejection(caseId, actor, tenantId);
  }

  private async requireSubmissionRow(caseId: string, tenantId?: string): Promise<SubmissionRow> {
    const row = await this.pipeline.loadSubmissionRow(caseId, tenantId);
    if (!row) {
      throw notFoundError('No claim submission for this case yet.');
    }
    return row;
  }
}

function cryptoRandom(): string {
  return globalThis.crypto.randomUUID();
}
