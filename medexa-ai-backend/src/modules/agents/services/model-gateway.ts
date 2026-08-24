import { Injectable } from '@nestjs/common';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { BedrockModelRole } from '../../../infrastructure/bedrock/models';

/**
 * Model gateway for agents — always tokenize then Bedrock (Claude).
 * Do not introduce OpenAI or other providers here.
 */
@Injectable()
export class ModelGateway {
  constructor(
    private readonly tokenization: TokenizationService,
    private readonly bedrock: BedrockGateway,
  ) {}

  async reason(clearOrTokenizedPrompt: string, alreadyTokenized = false) {
    const tokenized = alreadyTokenized
      ? { tokenizedText: clearOrTokenizedPrompt, tokenMap: {} }
      : this.tokenization.tokenize(clearOrTokenizedPrompt);

    return this.bedrock.invoke({
      tokenizedPrompt: tokenized.tokenizedText,
      role: BedrockModelRole.REASONING,
    });
  }

  async classify(clearOrTokenizedPrompt: string, alreadyTokenized = false) {
    const tokenized = alreadyTokenized
      ? { tokenizedText: clearOrTokenizedPrompt, tokenMap: {} }
      : this.tokenization.tokenize(clearOrTokenizedPrompt);

    return this.bedrock.invoke({
      tokenizedPrompt: tokenized.tokenizedText,
      role: BedrockModelRole.CLASSIFICATION,
    });
  }
}
