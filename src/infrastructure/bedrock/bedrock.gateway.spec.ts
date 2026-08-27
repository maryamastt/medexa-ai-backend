import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  BedrockRuntimeClient,
  ConverseCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { BedrockGateway } from './bedrock.gateway';
import { BedrockModelRole } from './models';

const SONNET_MODEL_ID = 'us.anthropic.claude-sonnet-4-6';
const HAIKU_MODEL_ID = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const SAFE_FAILURE_TEXT = '[stub] Bedrock invoke failed. Retry later.';

describe('BedrockGateway', () => {
  const configuredValues: Record<string, string> = {
    'aws.region': 'us-east-1',
    'bedrock.sonnetModelId': SONNET_MODEL_ID,
    'bedrock.haikuModelId': HAIKU_MODEL_ID,
  };

  function createGateway(
    values: Record<string, string | undefined> = configuredValues,
  ) {
    const config = {
      get: jest.fn((key: string) => values[key]),
    } as unknown as ConfigService;
    const gateway = new BedrockGateway(config);
    const send = jest.fn<(command: unknown) => Promise<unknown>>();

    (
      gateway as unknown as {
        client: Pick<BedrockRuntimeClient, 'send'>;
      }
    ).client = { send } as Pick<BedrockRuntimeClient, 'send'>;

    return { gateway, send };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('selects the Sonnet inference profile for reasoning', async () => {
    const { gateway, send } = createGateway();
    send.mockResolvedValue({ output: { message: { content: [] } } });

    await gateway.invoke({
      tokenizedPrompt: 'tokenized-input',
      role: BedrockModelRole.REASONING,
    });

    const command = send.mock.calls[0][0] as ConverseCommand;
    expect(command).toBeInstanceOf(ConverseCommand);
    expect(command.input.modelId).toBe(SONNET_MODEL_ID);
  });

  it('selects the Haiku inference profile for classification', async () => {
    const { gateway, send } = createGateway();
    send.mockResolvedValue({ output: { message: { content: [] } } });

    await gateway.invoke({
      tokenizedPrompt: 'tokenized-input',
      role: BedrockModelRole.CLASSIFICATION,
    });

    const command = send.mock.calls[0][0] as ConverseCommand;
    expect(command).toBeInstanceOf(ConverseCommand);
    expect(command.input.modelId).toBe(HAIKU_MODEL_ID);
  });

  it('returns response text and selected model for a successful invocation', async () => {
    const { gateway, send } = createGateway();
    send.mockResolvedValue({
      output: {
        message: {
          content: [{ text: 'model-output' }],
        },
      },
    });

    await expect(
      gateway.invoke({
        tokenizedPrompt: 'tokenized-input',
        role: BedrockModelRole.REASONING,
      }),
    ).resolves.toEqual({
      text: 'model-output',
      modelId: SONNET_MODEL_ID,
      stub: false,
    });
  });

  it('returns and logs only controlled failure information', async () => {
    const sensitiveMarker = ['DO', 'NOT', 'LEAK', 'PROMPT'].join('-');
    const rawErrorMessage = ['provider failure', sensitiveMarker].join(': ');
    const providerError = new Error(rawErrorMessage);
    providerError.name = ['UnsafeCategory', sensitiveMarker].join(':');
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { gateway, send } = createGateway();
    send.mockRejectedValue(providerError);

    const result = await gateway.invoke({
      tokenizedPrompt: sensitiveMarker,
      role: BedrockModelRole.REASONING,
    });
    const loggedOutput = JSON.stringify(warn.mock.calls);

    expect(result.stub).toBe(true);
    expect(result.modelId).toBe(SONNET_MODEL_ID);
    expect(result.text).toBe(SAFE_FAILURE_TEXT);
    expect(result.text).not.toContain(sensitiveMarker);
    expect(result.text).not.toContain(rawErrorMessage);
    expect(loggedOutput).not.toContain(sensitiveMarker);
    expect(loggedOutput).not.toContain(rawErrorMessage);
    expect(loggedOutput).toContain('category=UnknownError');
  });

  it('logs an allowlisted AWS failure category', async () => {
    const providerError = new Error('controlled provider failure');
    providerError.name = 'ThrottlingException';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { gateway, send } = createGateway();
    send.mockRejectedValue(providerError);

    await gateway.invoke({
      tokenizedPrompt: 'tokenized-input',
      role: BedrockModelRole.REASONING,
    });

    expect(JSON.stringify(warn.mock.calls)).toContain(
      'category=ThrottlingException',
    );
  });

  it('returns the no-config stub without creating an SDK client', async () => {
    const { gateway, send } = createGateway({
      'aws.region': 'us-east-1',
      'bedrock.sonnetModelId': undefined,
      'bedrock.haikuModelId': HAIKU_MODEL_ID,
    });
    const sdk = jest.spyOn(
      gateway as unknown as { sdk: () => BedrockRuntimeClient },
      'sdk',
    );

    await expect(
      gateway.invoke({
        tokenizedPrompt: 'tokenized-input',
        role: BedrockModelRole.REASONING,
      }),
    ).resolves.toEqual({
      text: '[stub] Bedrock not configured. Wire AWS credentials and model IDs.',
      modelId: 'stub',
      stub: true,
    });
    expect(sdk).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
