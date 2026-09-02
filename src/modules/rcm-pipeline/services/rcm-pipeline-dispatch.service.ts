import { Injectable, Logger } from '@nestjs/common';
import { EventBridgeClientService } from '../../../infrastructure/events/eventbridge.client';
import {
  CaseReadyForRcmPayload,
  DomainEventEnvelope,
  makeDomainEvent,
} from '../../../common/contracts/domain-events';
import { WP31_DOMAIN_EVENT } from '../rcm-pipeline.constants';

export type RcmPipelineDispatchInput = {
  eventId: string;
  tenantId: string;
  payload: CaseReadyForRcmPayload;
};

export type RcmPipelineDispatchResult = {
  accepted: boolean;
  stub: boolean;
  detailType: string;
};

/**
 * WP-31 external dispatch boundary.
 *
 * Publishes exactly one EventBridge event per handoff attempt. Step Functions
 * execution is owned by the EventBridge rule target in infrastructure — this
 * service does not call StartExecution to avoid duplicate orchestrations.
 */
@Injectable()
export class RcmPipelineDispatchService {
  private readonly logger = new Logger(RcmPipelineDispatchService.name);

  constructor(private readonly eventBridge: EventBridgeClientService) {}

  async dispatch(input: RcmPipelineDispatchInput): Promise<RcmPipelineDispatchResult> {
    const envelope: DomainEventEnvelope<CaseReadyForRcmPayload> = makeDomainEvent(
      WP31_DOMAIN_EVENT,
      input.tenantId,
      input.payload,
      { eventId: input.eventId },
    );

    const detail = {
      eventId: envelope.eventId,
      name: envelope.name,
      occurredAt: envelope.occurredAt,
      tenantId: envelope.tenantId,
      schemaVersion: envelope.payload.schemaVersion,
      payload: envelope.payload,
    };

    const result = await this.eventBridge.putEvent(WP31_DOMAIN_EVENT, detail);
    const accepted = !result.stub && !('error' in result && result.error);
    if (!accepted) {
      this.logger.warn(
        `WP-31 EventBridge dispatch deferred tenant=${input.tenantId} case=${input.payload.caseId}`,
      );
    }
    return {
      accepted,
      stub: Boolean(result.stub),
      detailType: WP31_DOMAIN_EVENT,
    };
  }
}
