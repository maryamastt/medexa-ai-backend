import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEV_TENANT_UUID, isUuid } from '../../../common/tenancy/tenant-context';
import { RemittanceIngestDto } from '../dto/ingest-remittance.dto';
import { ReconciliationService } from '../reconciliation.service';

/**
 * P2 remittance-q consumer (docs/reconciliation-aws-setup.md).
 *
 * Off unless RECON_ENABLE_QUEUE_CONSUMER=true AND SQS_REMITTANCE_QUEUE_URL is set.
 * Long-polls ReceiveMessage → same ingest path as HTTP POST …/reconciliation/remittances.
 */
@Injectable()
export class RemittanceQueueConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemittanceQueueConsumer.name);
  private client: SQSClient | null = null;
  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly recon: ReconciliationService,
  ) {}

  onModuleInit() {
    const enabled =
      this.config.get<boolean>('reconciliation.enableQueueConsumer') === true ||
      process.env.RECON_ENABLE_QUEUE_CONSUMER === 'true';
    const url =
      this.config.get<string>('sqs.remittanceQueueUrl') ??
      process.env.SQS_REMITTANCE_QUEUE_URL ??
      '';
    if (!enabled || !url) {
      this.logger.log(
        'Remittance queue consumer idle (HTTP ingest is primary). ' +
          'Enable with RECON_ENABLE_QUEUE_CONSUMER=true and SQS_REMITTANCE_QUEUE_URL.',
      );
      return;
    }

    this.client = new SQSClient({
      region: this.config.get<string>('aws.region') ?? process.env.AWS_REGION ?? 'me-central-1',
    });
    this.running = true;
    this.loopPromise = this.pollLoop(url);
    this.logger.log(`Remittance queue consumer polling ${url}`);
  }

  async onModuleDestroy() {
    this.running = false;
    await this.loopPromise?.catch(() => undefined);
  }

  private async pollLoop(queueUrl: string): Promise<void> {
    while (this.running) {
      try {
        const out = await this.client!.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            MaxNumberOfMessages: 5,
            WaitTimeSeconds: 20,
            VisibilityTimeout: 60,
          }),
        );
        for (const msg of out.Messages ?? []) {
          if (!msg.Body || !msg.ReceiptHandle) continue;
          try {
            await this.handleBody(msg.Body);
            await this.client!.send(
              new DeleteMessageCommand({
                QueueUrl: queueUrl,
                ReceiptHandle: msg.ReceiptHandle,
              }),
            );
          } catch (err) {
            this.logger.error(
              `Remittance message failed (left for retry/DLQ): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
      } catch (err) {
        this.logger.warn(
          `Remittance ReceiveMessage error: ${err instanceof Error ? err.message : String(err)}`,
        );
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async handleBody(raw: string): Promise<void> {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // EventBridge → SQS often wraps the detail
    const detail =
      parsed.detail && typeof parsed.detail === 'object'
        ? (parsed.detail as Record<string, unknown>)
        : parsed;
    const tenantRaw = String(
      detail.tenantId ?? detail.tenant_id ?? process.env.DEFAULT_TENANT_ID ?? '',
    ).trim();
    const tenantId = tenantRaw && isUuid(tenantRaw) ? tenantRaw : DEV_TENANT_UUID;

    const dto = {
      ...detail,
      lines: (detail.lines as RemittanceIngestDto['lines']) ?? [],
    } as RemittanceIngestDto;

    if (!dto.lines?.length) {
      throw new Error('remittance message missing lines[]');
    }

    await this.recon.ingestRemittance(dto, tenantId);
  }
}
