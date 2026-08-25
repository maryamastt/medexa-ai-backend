import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EventBridgeClient,
  PutEventsCommand,
} from '@aws-sdk/client-eventbridge';

/** EventBridge PutEvents — no-op when EVENT_BUS_NAME is unset. */
@Injectable()
export class EventBridgeClientService {
  private readonly logger = new Logger(EventBridgeClientService.name);
  private client: EventBridgeClient | null = null;

  constructor(private readonly config: ConfigService) {}

  private busName(): string | undefined {
    return this.config.get<string>('eventBridge.busName') || undefined;
  }

  private sdk(): EventBridgeClient {
    if (!this.client) {
      this.client = new EventBridgeClient({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }

  async putEvent(detailType: string, detail: Record<string, unknown>) {
    const EventBusName = this.busName();
    if (!EventBusName) {
      this.logger.debug(`EventBridge stub putEvent type=${detailType}`);
      return { stub: true, detailType, detail };
    }
    try {
      const out = await this.sdk().send(
        new PutEventsCommand({
          Entries: [
            {
              EventBusName,
              Source: 'medexa.api',
              DetailType: detailType,
              Detail: JSON.stringify(detail),
            },
          ],
        }),
      );
      return { stub: false, failedEntryCount: out.FailedEntryCount ?? 0 };
    } catch (err) {
      this.logger.warn(
        `EventBridge PutEvents failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { stub: true, error: true, detailType };
    }
  }
}
