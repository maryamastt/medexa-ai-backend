import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { ClaimPipelineService } from './claim-pipeline.service';
import {
  serializeClaimSubmission,
  type SubmissionRow,
} from '../serializers/submission.serializer';

@Injectable()
export class SubmissionAgent extends BaseAgent {
  readonly agentKey = 'claim_submission';

  constructor(private readonly pipeline: ClaimPipelineService) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const caseId = String(input.caseId ?? '');
    const actor = String(input.actor ?? 'system');
    const tenantId = input.tenantId ? String(input.tenantId) : undefined;
    const action = String(input.action ?? 'submit');

    if (action === 'acknowledge') {
      await this.pipeline.captureAcknowledgement(caseId, actor, tenantId);
    } else if (action === 'reject') {
      await this.pipeline.captureRejection(caseId, actor, tenantId);
    } else if (action === 'resubmit') {
      await this.pipeline.resubmitClaimSubmission(
        caseId,
        {
          resubmissionType: String(input.resubmissionType ?? 'Correction'),
          comment: String(input.comment ?? ''),
          attachmentDocumentId: input.attachmentDocumentId
            ? String(input.attachmentDocumentId)
            : undefined,
        },
        actor,
        tenantId,
      );
    } else {
      await this.pipeline.submitClaimSubmission(caseId, actor, tenantId);
    }

    const row = (await this.pipeline.loadSubmissionRow(caseId, tenantId)) as SubmissionRow | null;
    return {
      agentKey: this.agentKey,
      action,
      submissionId: row?.id ?? null,
      result: row ? serializeClaimSubmission(row) : null,
    };
  }
}
