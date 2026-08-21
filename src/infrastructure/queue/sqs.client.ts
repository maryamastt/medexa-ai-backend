import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Amazon SQS stub — agent tasks & integration messages (metadata only; no PHI). */
@Injectable()
export class SqsClient {
  private readonly logger = new Logger(SqsClient.name);

  constructor(private readonly config: ConfigService) {}

  async enqueueAgentTask(body: Record<string, unknown>) {
    const url = this.config.get<string>('sqs.agentTasksUrl');
    this.logger.debug(`SQS stub enqueue url=${url ?? 'unset'}`);
    return { messageId: `stub-${Date.now()}`, stub: true, body };
  }
}
