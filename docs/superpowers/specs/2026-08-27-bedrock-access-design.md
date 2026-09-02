# Amazon Bedrock Access Design

## Goal

Enable the deployed Medexa ECS backend to invoke Anthropic Claude through Amazon Bedrock in `us-east-1` using least-privilege IAM, current inference-profile IDs, and de-identified prompts only.

## Selected Models

- Reasoning and drafting: `us.anthropic.claude-sonnet-4-6`
- Classification: `us.anthropic.claude-haiku-4-5-20251001-v1:0`

The application continues to use the AWS SDK `ConverseCommand` through the existing `BedrockGateway`.

## One-Time Account Setup

An AWS administrator will open Amazon Bedrock in `us-east-1`, select an Anthropic model in the playground/model catalog, submit the Anthropic first-time-use form, and perform one safe test invocation. AWS Marketplace subscription permissions remain with the administrator and are not granted to the ECS runtime role.

## Runtime IAM

CDK will grant the ECS task role:

- `bedrock:InvokeModel`
- `bedrock:InvokeModelWithResponseStream`

Access will be scoped to the selected US inference profiles and their backing foundation models in the US destination Regions. The foundation-model permissions will be conditioned on invocation through the approved inference-profile ARNs. No model-management, Marketplace, training, customization, or broad `bedrock:*` permissions will be granted.

## Configuration

Update the backend secret values without replacing the secret:

- `BEDROCK_SONNET_MODEL_ID=us.anthropic.claude-sonnet-4-6`
- `BEDROCK_HAIKU_MODEL_ID=us.anthropic.claude-haiku-4-5-20251001-v1:0`

The secret contract defaults will be updated so new environments receive valid IDs. Existing secrets will be patched through a bounded script that preserves all unrelated and generated values. An ECS redeployment will load the new secret values.

## Application Behaviour

`BedrockGateway` remains the only application entry point to Bedrock. It will:

- accept tokenized/de-identified prompts only;
- select Sonnet for reasoning and Haiku for classification;
- use the configured AWS Region and ECS task-role credentials;
- avoid logging prompt or response content;
- log only safe operational metadata and a sanitized error category;
- retain the existing controlled stub fallback when Bedrock is unavailable.

Guardrail creation and policy tuning are intentionally deferred to a separate change. Empty guardrail settings will not be sent to Bedrock.

## Verification

1. Validate the selected inference profiles are visible in `us-east-1`.
2. Perform an administrator console or CLI invocation with synthetic, non-PHI text.
3. Run unit tests for model selection and failure handling.
4. Build and synthesize the backend/CDK application.
5. Deploy the ECS task-role and configuration changes.
6. Invoke a Bedrock-backed application flow with synthetic data.
7. Confirm `stub=false`, expected model ID, no authorization error, and no prompt/response content in CloudWatch.

## Security Constraints

- Never send clear PHI to Bedrock.
- Never expose model invocation as an unauthenticated diagnostic endpoint.
- Never grant Marketplace subscription permissions to ECS.
- Never use wildcard Bedrock actions.
- Limit model resources to the two approved Claude profiles and their required backing models.

## Acceptance Criteria

- Both selected models can be invoked from the deployed ECS task.
- The ECS role cannot invoke unrelated models or manage Bedrock resources.
- Existing secret values remain unchanged except for the two model IDs.
- Bedrock failures produce sanitized operational logs and controlled fallback behaviour.
- Tests, build, CDK synth, deployment, and synthetic smoke tests pass.
