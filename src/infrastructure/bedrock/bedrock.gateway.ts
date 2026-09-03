import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BedrockRuntimeClient,
  ConverseCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { BedrockModelRole } from './models';

const SAFE_AWS_ERROR_CATEGORIES = new Set([
  'AccessDeniedException',
  'ThrottlingException',
  'ValidationException',
  'ServiceUnavailableException',
  'ModelTimeoutException',
]);

export interface BedrockInvokeInput {
  /** Must be tokenized / de-identified text only — never clear PHI. */
  tokenizedPrompt: string;
  role: BedrockModelRole;
  systemPrompt?: string;
  maxTokens?: number;
}

export interface BedrockInvokeResult {
  text: string;
  modelId: string;
  stub: boolean;
  inputTokens?: number;
  outputTokens?: number;
}

/**
 * Sole application entry point to Amazon Bedrock (Claude Sonnet / Haiku).
 * Do not add OpenAI or other LLM SDKs. PHI must already be tokenized.
 */
@Injectable()
export class BedrockGateway {
  private readonly logger = new Logger(BedrockGateway.name);
  private client: BedrockRuntimeClient | null = null;

  constructor(private readonly config: ConfigService) {}

  private sdk(): BedrockRuntimeClient {
    if (!this.client) {
      this.client = new BedrockRuntimeClient({
        region: this.config.get<string>('aws.region') ?? 'me-central-1',
      });
    }
    return this.client;
  }

  async invoke(input: BedrockInvokeInput): Promise<BedrockInvokeResult> {
    const modelId =
      input.role === BedrockModelRole.REASONING
        ? this.config.get<string>('bedrock.sonnetModelId')
        : this.config.get<string>('bedrock.haikuModelId');

    if (!modelId) {
      this.logger.warn('Bedrock model ID not configured — returning stub response');
      return {
        text: '[stub] Bedrock not configured. Wire AWS credentials and model IDs.',
        modelId: 'stub',
        stub: true,
      };
    }

    try {
      const response = await this.sdk().send(
        new ConverseCommand({
          modelId,
          messages: [
            {
              role: 'user',
              content: [{ text: input.tokenizedPrompt }],
            },
          ],
          system: input.systemPrompt
            ? [{ text: input.systemPrompt }]
            : undefined,
          inferenceConfig: {
            maxTokens: input.maxTokens ?? 1024,
          },
        }),
      );
      const text =
        response.output?.message?.content
          ?.map((c) => ('text' in c ? c.text ?? '' : ''))
          .join('') ?? '';
      return {
        text,
        modelId,
        stub: false,
        inputTokens: response.usage?.inputTokens,
        outputTokens: response.usage?.outputTokens,
      };
    } catch (err) {
      const errorName = err instanceof Error ? err.name : undefined;
      const errorCategory =
        errorName && SAFE_AWS_ERROR_CATEGORIES.has(errorName)
          ? errorName
          : 'UnknownError';
      this.logger.warn(
        `Bedrock Converse failed model=${modelId} category=${errorCategory}`,
      );
      return {
        text: '[stub] Bedrock invoke failed. Retry later.',
        modelId,
        stub: true,
      };
    }
  }
}
