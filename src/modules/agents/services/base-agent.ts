/**
 * Shared agent runtime stubs for Medexa domain agents.
 * Agents call RulesEngine + Tokenization -> BedrockGateway — never OpenAI.
 */
export abstract class BaseAgent {
  abstract readonly agentKey: string;

  abstract run(input: Record<string, unknown>): Promise<Record<string, unknown>>;
}
