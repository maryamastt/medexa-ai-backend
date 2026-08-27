# Amazon Bedrock Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable the deployed ECS backend to invoke Claude Sonnet 4.6 and Claude Haiku 4.5 through approved US Bedrock inference profiles.

**Architecture:** Keep `BedrockGateway` as the only runtime entry point. Store inference-profile IDs in the existing backend secret, grant the ECS task role model-scoped invocation permissions through CDK, and patch only the two Bedrock keys in the existing secret.

**Tech Stack:** NestJS, AWS SDK v3 Bedrock Runtime and Secrets Manager, AWS CDK, ECS Fargate, Jest.

## Global Constraints

- AWS Region is `us-east-1`.
- Reasoning model is `us.anthropic.claude-sonnet-4-6`.
- Classification model is `us.anthropic.claude-haiku-4-5-20251001-v1:0`.
- Never send or log clear PHI, prompts, responses, credentials, or secret values.
- ECS receives only `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`.
- Marketplace subscription permissions stay with an administrator.
- Do not commit unless the user explicitly requests it.

---

## File Structure

- Modify `src/config/backend-env-secret-contract.ts` — canonical default model IDs.
- Modify `src/config/backend-env-secret-contract.spec.ts` — contract regression test.
- Create `src/config/bedrock-secret-sync.ts` — bounded read/validate/update of two model keys.
- Create `src/config/bedrock-secret-sync.spec.ts` — preservation and error-safety tests.
- Create `scripts/configure-bedrock-models.ts` — operator entry point.
- Modify `package.json` — `bedrock:configure` script.
- Modify `infra/lib/medexa-dev-stack.ts` — least-privilege ECS task-role policy.
- Create `src/infrastructure/bedrock/bedrock.gateway.spec.ts` — model selection and safe fallback tests.

### Task 1: Correct Bedrock model configuration

**Files:**
- Modify: `src/config/backend-env-secret-contract.ts:5-13`
- Modify: `src/config/backend-env-secret-contract.spec.ts`

**Interfaces:**
- Produces: `BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_SONNET_MODEL_ID`
- Produces: `BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_HAIKU_MODEL_ID`

- [ ] **Step 1: Add a failing contract test**

```ts
it('uses supported US Bedrock inference profiles', () => {
  const secret = createInitialBackendEnvSecret();
  expect(secret.BEDROCK_SONNET_MODEL_ID).toBe(
    'us.anthropic.claude-sonnet-4-6',
  );
  expect(secret.BEDROCK_HAIKU_MODEL_ID).toBe(
    'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  );
});
```

- [ ] **Step 2: Run the test and verify the old IDs fail**

Run: `npm test -- --runInBand src/config/backend-env-secret-contract.spec.ts`

Expected: FAIL showing the current Sonnet 4 and invalid Haiku 4 values.

- [ ] **Step 3: Replace the defaults**

```ts
BEDROCK_SONNET_MODEL_ID: 'us.anthropic.claude-sonnet-4-6',
BEDROCK_HAIKU_MODEL_ID:
  'us.anthropic.claude-haiku-4-5-20251001-v1:0',
```

- [ ] **Step 4: Re-run the focused test**

Run: `npm test -- --runInBand src/config/backend-env-secret-contract.spec.ts`

Expected: PASS.

### Task 2: Add bounded existing-secret synchronization

**Files:**
- Create: `src/config/bedrock-secret-sync.ts`
- Create: `src/config/bedrock-secret-sync.spec.ts`
- Create: `scripts/configure-bedrock-models.ts`
- Modify: `package.json:7-23`

**Interfaces:**
- Produces: `syncBedrockModelIds(client: SecretsManagerClient): Promise<'updated' | 'unchanged'>`
- Consumes: `BACKEND_ENV_SECRET_NAME`, `BACKEND_ENV_SECRET_DEFAULTS`, and `validateBackendEnvSecretString`

- [ ] **Step 1: Write failing preservation tests**

```ts
it('updates only the two Bedrock model IDs', async () => {
  const original = createInitialBackendEnvSecret();
  original.BEDROCK_SONNET_MODEL_ID = 'old-sonnet';
  original.BEDROCK_HAIKU_MODEL_ID = 'old-haiku';
  const send = jest
    .fn()
    .mockResolvedValueOnce({ SecretString: JSON.stringify(original) })
    .mockResolvedValueOnce({});

  await expect(syncBedrockModelIds({ send } as never)).resolves.toBe('updated');
  const put = send.mock.calls[1][0].input;
  const updated = JSON.parse(put.SecretString);
  expect({ ...updated, BEDROCK_SONNET_MODEL_ID: 'old-sonnet',
    BEDROCK_HAIKU_MODEL_ID: 'old-haiku' }).toEqual(original);
});

it('does not write when model IDs already match', async () => {
  const secret = createInitialBackendEnvSecret();
  const send = jest.fn().mockResolvedValue({
    SecretString: JSON.stringify(secret),
  });
  await expect(syncBedrockModelIds({ send } as never)).resolves.toBe('unchanged');
  expect(send).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run the tests and verify the missing module fails**

Run: `npm test -- --runInBand src/config/bedrock-secret-sync.spec.ts`

Expected: FAIL because `syncBedrockModelIds` does not exist.

- [ ] **Step 3: Implement the bounded update**

```ts
export async function syncBedrockModelIds(
  client: SecretsManagerClient,
): Promise<'updated' | 'unchanged'> {
  const response = await client.send(
    new GetSecretValueCommand({ SecretId: BACKEND_ENV_SECRET_NAME }),
  );
  if (!response.SecretString) {
    throw new Error('Backend environment secret must use a JSON SecretString value');
  }
  const current = validateBackendEnvSecretString(response.SecretString);
  const next = {
    ...current,
    BEDROCK_SONNET_MODEL_ID:
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_SONNET_MODEL_ID,
    BEDROCK_HAIKU_MODEL_ID:
      BACKEND_ENV_SECRET_DEFAULTS.BEDROCK_HAIKU_MODEL_ID,
  };
  if (
    next.BEDROCK_SONNET_MODEL_ID === current.BEDROCK_SONNET_MODEL_ID &&
    next.BEDROCK_HAIKU_MODEL_ID === current.BEDROCK_HAIKU_MODEL_ID
  ) {
    return 'unchanged';
  }
  await client.send(new PutSecretValueCommand({
    SecretId: BACKEND_ENV_SECRET_NAME,
    SecretString: JSON.stringify(next),
  }));
  return 'updated';
}
```

- [ ] **Step 4: Add the operator script and package command**

```ts
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { syncBedrockModelIds } from '../src/config/bedrock-secret-sync';

syncBedrockModelIds(new SecretsManagerClient({ region: 'us-east-1' }))
  .then((result) => console.log(`Bedrock model configuration: ${result}`))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
```

Add to `package.json`:

```json
"bedrock:configure": "ts-node scripts/configure-bedrock-models.ts"
```

- [ ] **Step 5: Run focused tests**

Run: `npm test -- --runInBand src/config/bedrock-secret-sync.spec.ts src/config/backend-env-secret-contract.spec.ts`

Expected: PASS with no secret values in output.

### Task 3: Grant least-privilege Bedrock runtime access

**Files:**
- Modify: `infra/lib/medexa-dev-stack.ts:209-217`

**Interfaces:**
- Consumes: ECS `taskDefinition.taskRole`
- Produces: IAM statements for two US inference profiles and their backing foundation models

- [ ] **Step 1: Define the approved profiles and destination Regions**

```ts
const bedrockActions = [
  'bedrock:InvokeModel',
  'bedrock:InvokeModelWithResponseStream',
];
const bedrockDestinationRegions = ['us-east-1', 'us-east-2', 'us-west-2'];
const bedrockModels = [
  {
    profileId: 'us.anthropic.claude-sonnet-4-6',
    foundationModelId: 'anthropic.claude-sonnet-4-6',
  },
  {
    profileId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
  },
];
```

- [ ] **Step 2: Grant each profile and only its backing models**

```ts
for (const model of bedrockModels) {
  const profileArn =
    `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${model.profileId}`;
  taskDefinition.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: bedrockActions,
    resources: [profileArn],
  }));
  taskDefinition.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
    actions: bedrockActions,
    resources: bedrockDestinationRegions.map(
      (region) =>
        `arn:aws:bedrock:${region}::foundation-model/${model.foundationModelId}`,
    ),
    conditions: {
      StringEquals: { 'bedrock:InferenceProfileArn': profileArn },
    },
  }));
}
```

- [ ] **Step 3: Type-check and synthesize**

Run: `cd infra && npm run build && npx cdk synth`

Expected: exit 0; synthesized task-role policy contains only the two Bedrock actions, two profile IDs, and matching foundation-model IDs.

- [ ] **Step 4: Inspect the synthesized policy**

Run from `infra`: `rg "bedrock:InvokeModel|claude-sonnet-4-6|claude-haiku-4-5" cdk.out/MedexaDevStack.template.json`

Expected: both model families appear; no `bedrock:*` or `aws-marketplace:*` action appears.

### Task 4: Verify gateway selection and safe failure behaviour

**Files:**
- Create: `src/infrastructure/bedrock/bedrock.gateway.spec.ts`
- Modify: `src/infrastructure/bedrock/bedrock.gateway.ts` only if the test reveals unsafe error content

**Interfaces:**
- Consumes: `BedrockGateway.invoke(BedrockInvokeInput)`
- Verifies: reasoning selects Sonnet, classification selects Haiku, and errors do not log prompt text

- [ ] **Step 1: Add tests with a mocked Bedrock Runtime client**

```ts
function makeGateway(send: jest.Mock) {
  const values: Record<string, string> = {
    'aws.region': 'us-east-1',
    'bedrock.sonnetModelId': 'us.anthropic.claude-sonnet-4-6',
    'bedrock.haikuModelId':
      'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  };
  const gateway = new BedrockGateway({
    get: jest.fn((key: string) => values[key]),
  } as never);
  (gateway as unknown as { client: { send: jest.Mock } }).client = { send };
  return gateway;
}

it('selects the configured model for each role', async () => {
  const send = jest.fn().mockResolvedValue({
    output: { message: { content: [{ text: 'ok' }] } },
  });
  const gateway = makeGateway(send);
  await gateway.invoke({ tokenizedPrompt: 'synthetic', role: BedrockModelRole.REASONING });
  expect(send.mock.calls[0][0].input.modelId).toBe(
    'us.anthropic.claude-sonnet-4-6',
  );
  await gateway.invoke({ tokenizedPrompt: 'synthetic', role: BedrockModelRole.CLASSIFICATION });
  expect(send.mock.calls[1][0].input.modelId).toBe(
    'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  );
});
```

- [ ] **Step 2: Run focused tests**

Run: `npm test -- --runInBand src/infrastructure/bedrock/bedrock.gateway.spec.ts`

Expected: PASS after the mock injects the SDK client; no prompt appears in captured logs.

- [ ] **Step 3: Run full backend verification**

Run: `npm test -- --runInBand && npm run build`

Expected: all non-environment-dependent tests pass and build exits 0.

### Task 5: Account activation, deployment, and smoke test

**Files:**
- No source files

**Interfaces:**
- Consumes: approved Anthropic account access, updated secret, and deployed task-role policy
- Produces: verified Bedrock invocation from the live ECS backend

- [ ] **Step 1: Reauthenticate the AWS CLI**

Run: `aws login`

Expected: AWS session established for account `732681370746`.

- [ ] **Step 2: Complete Anthropic first-time use**

In AWS Console, switch to `us-east-1`, open Amazon Bedrock, choose Model Catalog or Chat Playground, select Claude Sonnet 4.6, submit the Anthropic usage form, and invoke it with `Reply only with OK`. Repeat a test with Claude Haiku 4.5.

Expected: both models return `OK`; no real patient or claim data is used.

- [ ] **Step 3: Patch the existing secret**

Run from repository root: `npm run bedrock:configure`

Expected: `Bedrock model configuration: updated` or `unchanged`; no secret value is printed.

- [ ] **Step 4: Deploy the stack**

Run: `cd infra && npx cdk deploy MedexaDevStack`

Expected: ECS reaches steady state and CloudFormation reports `UPDATE_COMPLETE`.

- [ ] **Step 5: Run a synthetic application smoke test**

Start a one-off task from the deployed ECS task definition, reusing its private subnet and security group. Override `ApiContainer` with a Node command that calls `ConverseCommand` once for each configured model using only `Reply with OK` as input:

```powershell
$cluster = 'medexa-dev'
$service = 'MedexaDevStack-ApiServiceC9037CF0-RSWvczkAov01'
$taskArn = aws ecs list-tasks --cluster $cluster --service-name $service --desired-status RUNNING --region us-east-1 --query 'taskArns[0]' --output text
$task = aws ecs describe-tasks --cluster $cluster --tasks $taskArn --region us-east-1 | ConvertFrom-Json
$subnet = ($task.tasks[0].attachments[0].details | Where-Object name -eq 'subnetId').value
$securityGroup = ($task.tasks[0].attachments[0].details | Where-Object name -eq 'networkInterfaceId').value
$eni = aws ec2 describe-network-interfaces --network-interface-ids $securityGroup --region us-east-1 | ConvertFrom-Json
$securityGroup = $eni.NetworkInterfaces[0].Groups[0].GroupId
$taskDefinition = $task.tasks[0].taskDefinitionArn
$script = "const {BedrockRuntimeClient,ConverseCommand}=require('@aws-sdk/client-bedrock-runtime');const ids=[process.env.BEDROCK_SONNET_MODEL_ID,process.env.BEDROCK_HAIKU_MODEL_ID];Promise.all(ids.map(modelId=>new BedrockRuntimeClient({region:'us-east-1'}).send(new ConverseCommand({modelId,messages:[{role:'user',content:[{text:'Reply with OK'}]}],inferenceConfig:{maxTokens:8}})))).then(()=>console.log(JSON.stringify({bedrockSmoke:'ok',models:ids}))).catch(e=>{console.error(JSON.stringify({bedrockSmoke:'failed',name:e.name,message:e.message}));process.exit(1)})"
$overrides = @{ containerOverrides = @(@{ name = 'ApiContainer'; command = @('node', '-e', $script) }) } | ConvertTo-Json -Compress -Depth 6
aws ecs run-task --cluster $cluster --task-definition $taskDefinition --launch-type FARGATE --network-configuration "awsvpcConfiguration={subnets=[$subnet],securityGroups=[$securityGroup],assignPublicIp=DISABLED}" --overrides $overrides --region us-east-1
```

Expected: the one-off task exits `0`; its `/medexa/dev/api` stream contains `{"bedrockSmoke":"ok"}` and both selected model IDs, with no prompt, response, token, credential, or PHI content.
