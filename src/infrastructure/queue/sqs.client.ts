import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';

/** Amazon SQS — agent tasks & integration messages (metadata only; no PHI). */
@Injectable()
export class SqsClient {
  private readonly logger = new Logger(SqsClient.name);
  private client: SQSClient | null = null;

  constructor(private readonly config: ConfigService) {}

  private sdk(): SQSClient {
    if (!this.client) {
      this.client = new SQSClient({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }

  async enqueueAgentTask(body: Record<string, unknown>) {
    return this.send(this.config.get<string>('sqs.agentTasksUrl'), body);
  }

  /**
   * P3 appeal-gen-q — WP-85 async appeal generation after actions.denialHandoff.
   * No-op (stub) when SQS_APPEAL_GEN_QUEUE_URL is unset; P0/P1 denials stay in-process.
   */
  async enqueueAppealGen(body: Record<string, unknown>) {
    return this.send(this.config.get<string>('sqs.appealGenQueueUrl'), body);
  }

  private async send(url: string | undefined, body: Record<string, unknown>) {
    if (!url) {
      this.logger.debug('SQS stub enqueue url=unset');
      return { messageId: `stub-${Date.now()}`, stub: true, body };
    }
    try {
      const out = await this.sdk().send(
        new SendMessageCommand({
          QueueUrl: url,
          MessageBody: JSON.stringify(body),
        }),
      );
      return { messageId: out.MessageId ?? `sqs-${Date.now()}`, stub: false, body };
    } catch (err) {
      this.logger.warn(
        `SQS SendMessage failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { messageId: `stub-${Date.now()}`, stub: true, error: true, body };
    }
  }
}
