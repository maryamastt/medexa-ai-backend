import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BedrockModelRole } from './models';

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
}

/**
 * Sole application entry point to Amazon Bedrock (Claude Sonnet / Haiku).
 * Do not add OpenAI or other LLM SDKs. PHI must already be tokenized.
 */
@Injectable()
export class BedrockGateway {
  private readonly logger = new Logger(BedrockGateway.name);

  constructor(private readonly config: ConfigService) {}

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

    // Skeleton: real BedrockRuntimeClient invoke goes here (Converse / InvokeModel).
    this.logger.debug(`Bedrock invoke stub model=${modelId} role=${input.role}`);
    return {
      text: '[stub] Bedrock invoke not implemented yet.',
      modelId,
      stub: true,
    };
  }
}
