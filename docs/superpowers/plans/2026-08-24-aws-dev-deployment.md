# Medexa AWS Dev Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy the `live-be` NestJS backend to a synthetic-only AWS development environment in `us-east-1` using ECS Fargate, Aurora PostgreSQL, API Gateway, Cognito, CDK, and GitHub Actions OIDC.

**Architecture:** A foundation CDK stack owns ECR and the branch-restricted GitHub OIDC deployment role. An application stack owns networking, Aurora, Cognito, private ECS tasks, internal ALB, API Gateway VPC Link, logs, secrets, and the database initialization task. The first deployment is local; subsequent image and stack deployments run from GitHub Actions.

**Tech Stack:** Node.js 22, NestJS 11, TypeScript 5, Docker, AWS CDK v2, ECS Fargate, ECR, API Gateway HTTP API, ALB, Aurora PostgreSQL 16 Serverless v2, Cognito, Secrets Manager, CloudWatch, GitHub Actions OIDC.

## Global Constraints

- Deploy only to `us-east-1` while the UAE region is unavailable.
- Use synthetic data only; no PHI, production backup, real payer, or EDCH/DHPO data.
- Branch is `live-be`; the literal `*` is not valid in a Git branch name.
- No OpenAI dependency or permissions.
- ECS tasks, ALB, and Aurora remain private; only API Gateway is public.
- Health and OpenID discovery routes are public; all other API routes require Cognito JWT authorization.
- No long-lived AWS keys in the repository or GitHub.
- Redis, SQS, EventBridge, Step Functions, Bedrock, S3 documents, FHIR infrastructure, WAF, ACM, and custom domains remain disabled in phase one.
- Do not commit, push, or run `cdk deploy` without explicit user authorization.

---

### Task 1: Make the Application Safe for a Public Dev Endpoint

**Files:**
- Create: `src/common/decorators/public.decorator.ts`
- Create: `src/common/guards/auth.guard.spec.ts`
- Modify: `src/common/guards/auth.guard.ts`
- Modify: `src/common/guards/tenant.guard.ts`
- Modify: `src/modules/health/health.controller.ts`
- Modify: `src/modules/health/root.controller.ts`
- Modify: `src/config/configuration.ts`
- Modify: `src/infrastructure/database/database.config.ts`
- Modify: `src/infrastructure/prisma/prisma.service.ts`
- Create: `.dockerignore`

**Interfaces:**
- Produces: `PUBLIC_ROUTE_KEY = 'medexa:is-public'`
- Produces: `Public(): CustomDecorator`
- Produces: `buildDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined`
- Preserves: local `DATABASE_URL`
- Consumes: Cognito `Authorization: Bearer <jwt>`

- [ ] **Step 1: Add failing guard tests**

Test these behaviors in `src/common/guards/auth.guard.spec.ts`:

```typescript
it('allows a route marked public without identity', async () => {
  reflector.getAllAndOverride.mockReturnValue(true);
  await expect(guard.canActivate(context)).resolves.toBe(true);
});

it('rejects x-user-sub when Cognito is configured', async () => {
  reflector.getAllAndOverride.mockReturnValue(false);
  config.get.mockImplementation((key: string) =>
    key === 'cognito.issuer' ? 'https://cognito-idp.us-east-1.amazonaws.com/pool' : undefined,
  );
  request.headers = { 'x-user-sub': 'spoofed' };
  await expect(guard.canActivate(context)).rejects.toThrow('Missing Bearer token');
});

it('loads the account from a verified Cognito subject', async () => {
  reflector.getAllAndOverride.mockReturnValue(false);
  request.headers = { authorization: 'Bearer token' };
  verifier.verify.mockResolvedValue({ sub: 'user-sub', tenant_id: 'tenant-id' });
  accounts.findByCognitoSub.mockResolvedValue({ id: 'user-id', tenant: { id: 'tenant-id' } });
  await expect(guard.canActivate(context)).resolves.toBe(true);
  expect(request.user.id).toBe('user-id');
});
```

- [ ] **Step 2: Run the focused test and confirm failure**

Run:

```powershell
npm test -- --runInBand src/common/guards/auth.guard.spec.ts
```

Expected: FAIL because public metadata and Cognito verification are not integrated.

- [ ] **Step 3: Implement public-route metadata and Cognito-backed authentication**

Create:

```typescript
// src/common/decorators/public.decorator.ts
import { SetMetadata } from '@nestjs/common';

export const PUBLIC_ROUTE_KEY = 'medexa:is-public';
export const Public = () => SetMetadata(PUBLIC_ROUTE_KEY, true);
```

Update `AuthGuard` to inject `Reflector`, `ConfigService`, and a focused JWT verifier service. The guard must:

```typescript
const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
  context.getHandler(),
  context.getClass(),
]);
if (isPublic) return true;
```

When Cognito issuer exists, require Bearer authentication, verify issuer/audience/JWKS, load the account by `sub`, and reject a token `tenant_id` that differs from `user.tenant.id`. Permit `x-user-sub` only when `NODE_ENV=development` and Cognito issuer is unset.

Update `TenantGuard` with the same public metadata bypass. Mark root and both health handlers with `@Public()`.

- [ ] **Step 4: Add environment-field database URL support**

Add:

```typescript
export function buildDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  const { DB_HOST, DB_PORT = '5432', DB_NAME, DB_USER, DB_PASSWORD } = env;
  if (!DB_HOST || !DB_NAME || !DB_USER || !DB_PASSWORD) return undefined;
  return `postgresql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}@${DB_HOST}:${DB_PORT}/${DB_NAME}?sslmode=require`;
}
```

Use this function in `configuration.ts`, TypeORM config, and the primary Prisma service.

- [ ] **Step 5: Add a minimal Docker context**

Create `.dockerignore` containing:

```text
node_modules
dist
coverage
.git
.github
.env
.env.*
infra/node_modules
infra/cdk.out
docs
*.log
```

- [ ] **Step 6: Verify application behavior**

Run:

```powershell
npm test -- --runInBand src/common/guards/auth.guard.spec.ts
npm run build
```

Expected: tests PASS and Nest build exits 0.

---

### Task 2: Create the CDK Application and Typed Environment Configuration

**Files:**
- Create: `infra/package.json`
- Create: `infra/tsconfig.json`
- Create: `infra/cdk.json`
- Create: `infra/bin/app.ts`
- Create: `infra/lib/config/dev-config.ts`
- Create: `infra/test/config.spec.ts`

**Interfaces:**
- Produces: `DevConfig`
- Produces: `foundationStackName = 'MedexaDevFoundation'`
- Produces: `appStackName = 'MedexaDevApp'`

- [ ] **Step 1: Initialize dependencies**

From `infra/` run:

```powershell
npm init -y
npm install aws-cdk-lib constructs
npm install --save-dev typescript ts-node jest ts-jest @types/jest @types/node
```

Add scripts:

```json
{
  "build": "tsc --noEmit",
  "test": "jest --runInBand",
  "synth": "cdk synth",
  "diff": "cdk diff --all"
}
```

- [ ] **Step 2: Add a failing configuration test**

```typescript
expect(devConfig.region).toBe('us-east-1');
expect(devConfig.githubRepository).toBe('samsidd/medexa-ai-backend');
expect(devConfig.githubBranch).toBe('live-be');
expect(devConfig.syntheticOnly).toBe(true);
expect(devConfig.enableRedis).toBe(false);
expect(devConfig.enableBedrock).toBe(false);
```

- [ ] **Step 3: Implement typed configuration**

Define:

```typescript
export interface DevConfig {
  account: string;
  region: 'us-east-1';
  environmentName: 'dev';
  githubRepository: 'samsidd/medexa-ai-backend';
  githubBranch: 'live-be';
  syntheticOnly: true;
  apiCpu: 512;
  apiMemoryMiB: 1024;
  desiredCount: 1;
  auroraMinAcu: 0.5;
  auroraMaxAcu: 2;
  enableRedis: false;
  enableBedrock: false;
}
```

Require `CDK_DEFAULT_ACCOUNT` at synth time and fail with a clear message when absent.

- [ ] **Step 4: Wire the CDK entry point**

`infra/bin/app.ts` must instantiate `MedexaDevFoundationStack` and `MedexaDevAppStack` with explicit account/region, tags, and stack dependency.

- [ ] **Step 5: Verify config**

Run:

```powershell
npm test
npm run build
```

Expected: PASS.

---

### Task 3: Implement ECR and GitHub OIDC Foundation

**Files:**
- Create: `infra/lib/stacks/foundation-stack.ts`
- Create: `infra/test/foundation-stack.spec.ts`

**Interfaces:**
- Produces: `repository: ecr.Repository`
- Produces: `githubDeployRole: iam.Role`
- Outputs: `EcrRepositoryUri`, `GithubDeployRoleArn`

- [ ] **Step 1: Write failing CDK assertions**

Assert:

```typescript
template.resourceCountIs('AWS::ECR::Repository', 1);
template.hasResourceProperties('AWS::IAM::Role', {
  AssumeRolePolicyDocument: {
    Statement: Match.arrayWith([
      Match.objectLike({
        Condition: {
          StringEquals: {
            'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
          },
          StringLike: {
            'token.actions.githubusercontent.com:sub':
              'repo:samsidd/medexa-ai-backend:ref:refs/heads/live-be',
          },
        },
      }),
    ]),
  },
});
```

- [ ] **Step 2: Implement foundation resources**

Create one ECR repository with scan-on-push, AES-256 encryption, mutable tags for `live-be`, and lifecycle rules retaining the latest 20 images.

Create or reference the GitHub OIDC provider and a role with the exact branch trust condition. Grant the deployment role only the service families required by the two Medexa dev stacks plus `iam:PassRole` restricted by `iam:PassedToService`.

- [ ] **Step 3: Verify foundation synthesis**

Run:

```powershell
npm test -- foundation-stack.spec.ts
npx cdk synth MedexaDevFoundation
```

Expected: one repository, one OIDC provider, one deploy role, and no secrets in outputs.

---

### Task 4: Implement Private Networking, Aurora, and Secrets

**Files:**
- Create: `infra/lib/constructs/network.ts`
- Create: `infra/lib/constructs/database.ts`
- Create: `infra/lib/stacks/app-stack.ts`
- Create: `infra/test/network-data.spec.ts`

**Interfaces:**
- `NetworkResources`: VPC, VPC Link SG, ALB SG, ECS SG, DB SG
- `DatabaseResources`: Aurora cluster, administrator secret, application secret

- [ ] **Step 1: Write failing network/data assertions**

Assert:

```typescript
template.hasResourceProperties('AWS::EC2::NatGateway', {});
template.hasResourceProperties('AWS::RDS::DBCluster', {
  EngineMode: 'provisioned',
  ServerlessV2ScalingConfiguration: {
    MinCapacity: 0.5,
    MaxCapacity: 2,
  },
  StorageEncrypted: true,
});
```

Assert no public DB instance and security-group ingress only follows VPC Link → ALB → ECS → DB.

- [ ] **Step 2: Implement VPC and security groups**

Use two availability zones:

```typescript
subnetConfiguration: [
  { name: 'public-egress', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
  { name: 'private-app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
  { name: 'isolated-data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
],
natGateways: 1,
```

- [ ] **Step 3: Implement Aurora and secrets**

Create Aurora PostgreSQL 16 Serverless v2 with:

- Database name `medexa_dev`.
- Generated admin secret.
- Deletion protection disabled for dev.
- Snapshot removal policy.
- Seven-day backups.
- Encrypted storage.
- Isolated data subnets.

Create an application database secret containing generated `medexa_app` credentials plus cluster host, port, and database name. Create separate generated Secrets Manager values for `PHI_ENCRYPTION_KEY` and `PHI_HMAC_KEY`.

The API task must never receive the Aurora administrator secret. Only the one-off database initialization task may read it.

- [ ] **Step 4: Verify network/data**

Run:

```powershell
npm test -- network-data.spec.ts
npx cdk synth MedexaDevApp
```

Expected: synth succeeds and no secret plaintext appears in the template.

---

### Task 5: Implement ECS, Internal ALB, Cognito, and HTTP API

**Files:**
- Create: `infra/lib/constructs/identity.ts`
- Create: `infra/lib/constructs/compute.ts`
- Create: `infra/lib/constructs/edge.ts`
- Modify: `infra/lib/stacks/app-stack.ts`
- Create: `infra/test/compute-edge.spec.ts`

**Interfaces:**
- `IdentityResources`: user pool, public app client, issuer
- `ComputeResources`: cluster, task definition, service, internal listener, log group
- `EdgeResources`: HTTP API, VPC Link, API URL

- [ ] **Step 1: Write failing compute/edge assertions**

Assert:

```typescript
template.hasResourceProperties('AWS::ECS::TaskDefinition', {
  Cpu: '512',
  Memory: '1024',
  NetworkMode: 'awsvpc',
  RequiresCompatibilities: ['FARGATE'],
});
template.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
  Scheme: 'internal',
});
template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
  GenerateSecret: false,
});
template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
  AuthorizerType: 'JWT',
});
```

- [ ] **Step 2: Implement Cognito**

Create a user pool with email sign-in, MFA optional for dev, deletion protection disabled, and a public app client with no secret. Configure authorization code flow and PKCE-compatible callback/logout placeholder URLs from CDK context.

- [ ] **Step 3: Implement ECS and ALB**

Use the ECR image tag supplied by CDK context:

```text
-c imageTag=<git-sha-or-live-be>
```

Configure:

- Fargate 512 CPU / 1024 MiB.
- Desired count 1.
- No public IP.
- Container port 3000.
- 90-day CloudWatch log group.
- Deployment circuit breaker with rollback.
- Internal ALB listener on port 80.
- Target health path `/api/v1/health/ready`.

Inject non-secret environment values and individual fields from the application database secret:

```text
NODE_ENV=development
PORT=3000
API_PREFIX=api/v1
AWS_REGION=us-east-1
DEPLOYMENT_ENVIRONMENT=development
PAYER_PROVIDER=mock
ELIGIBILITY_QA_MODE=true
TYPEORM_MIGRATIONS_RUN=false
```

Do not inject `REDIS_URL`, Bedrock model IDs, or queue/event variables.

- [ ] **Step 4: Implement API Gateway**

Create an HTTP API, VPC Link, and ALB integration. Configure:

- Public `GET /`
- Public `GET /api/v1/health`
- Public `GET /api/v1/health/ready`
- JWT-authorized `$default` route
- CORS from a context-provided development frontend origin

- [ ] **Step 5: Verify compute/edge**

Run:

```powershell
npm test -- compute-edge.spec.ts
npx cdk synth MedexaDevApp -c imageTag=live-be
```

Expected: private compute and data resources, public API Gateway only, and JWT authorization on the default route.

---

### Task 6: Add Controlled Development Database Initialization

**Files:**
- Create: `scripts/initialize-dev-database.ts`
- Create: `scripts/initialize-dev-database.spec.ts`
- Modify: `package.json`
- Modify: `Dockerfile`
- Modify: `infra/lib/constructs/compute.ts`
- Modify: `infra/lib/stacks/app-stack.ts`

**Interfaces:**
- Produces command: `npm run database:init:dev`
- Produces ECS task definition family: `medexa-dev-db-init`
- Consumes: Aurora administrator secret and generated `medexa_app` secret

- [ ] **Step 1: Add failing command-builder tests**

Test that initialization refuses to run unless:

```text
DEPLOYMENT_ENVIRONMENT=development
ELIGIBILITY_QA_MODE=true
ALLOW_PRISMA_DB_PUSH=true
```

Test that administrator and application connections use separate injected fields and never log either resulting URL. Test generated SQL includes:

```sql
ALTER TABLE "<table>" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "<table>" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "<table>"
USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```

- [ ] **Step 2: Implement development-only initialization**

The script must:

1. Validate synthetic-development safety flags.
2. Connect as the Aurora administrator with `pg`.
3. execute `CREATE EXTENSION IF NOT EXISTS pgcrypto`.
4. execute `CREATE EXTENSION IF NOT EXISTS vector`.
5. spawn `npx prisma db push` using only the administrator URL in child-process environment.
6. spawn the compiled TypeORM migration command using only the administrator URL in child-process environment.
7. create/update the non-owner `medexa_app` login using its separately generated secret.
8. grant schema usage, table DML, and sequence usage to `medexa_app`.
9. enumerate public tables containing `tenant_id`, enable and force RLS, and create the tenant isolation policy idempotently.
10. redact credentials from all errors.

Add scripts:

```json
{
  "migration:run:prod": "node ./node_modules/typeorm/cli.js migration:run -d dist/infrastructure/database/data-source.js",
  "database:init:dev": "node dist/scripts/initialize-dev-database.js"
}
```

Ensure Nest compilation includes `scripts/**/*.ts` in the production image.

- [ ] **Step 3: Add the one-off ECS task**

Use the same image, subnets, and ECS security group as the API service. Inject both administrator and application database secrets into this task only. Override command with:

```text
npm run database:init:dev
```

Do not schedule it as a service.

- [ ] **Step 4: Verify initialization safety**

Run:

```powershell
npm test -- --runInBand scripts/initialize-dev-database.spec.ts
npm run build
docker build -t medexa-api:live-be .
```

Expected: tests/build/image PASS; initialization refuses to run locally without all safety flags.

---

### Task 7: Add GitHub Actions OIDC Deployment

**Files:**
- Create: `.github/workflows/deploy-live-be.yml`
- Create: `scripts/smoke-test.mjs`
- Create: `docs/deployment/aws-dev-runbook.md`

**Interfaces:**
- Consumes GitHub variables: `AWS_REGION`, `AWS_ACCOUNT_ID`, `AWS_ROLE_ARN`
- Consumes CDK output: ECR URI, cluster name, service name, API URL
- Trigger: push to `live-be` and `workflow_dispatch`

- [ ] **Step 1: Implement least-privilege workflow permissions**

Use:

```yaml
permissions:
  id-token: write
  contents: read
```

Do not define AWS access key secrets.

- [ ] **Step 2: Implement build and deployment jobs**

The workflow must:

1. Check out code.
2. Set up Node 22.
3. Run `npm ci`, tests, and build.
4. Assume `AWS_ROLE_ARN` with OIDC.
5. Log in to ECR.
6. Build and push commit-SHA and `live-be` tags.
7. Install `infra/` dependencies.
8. Run CDK synth.
9. Deploy `MedexaDevApp` using the commit SHA image tag.
10. Wait for ECS stability.
11. Smoke-test readiness.

The migration task must run only when `workflow_dispatch` input `run_migrations=true`.

- [ ] **Step 3: Add smoke test**

`scripts/smoke-test.mjs` must accept `API_URL`, call `/api/v1/health/ready`, require HTTP 200, and verify:

```json
{
  "status": "ok",
  "service": "node-medexa-backend"
}
```

- [ ] **Step 4: Document GitHub variables and first deployment**

The runbook must list the exact repository variables, first local foundation deployment, initial ECR push, application deployment, migration task invocation, rollback, and `cdk destroy` process.

- [ ] **Step 5: Validate workflow structure**

Run a YAML parser and repository tests. Expected: valid YAML and no occurrences of `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY`.

---

### Task 8: Complete Local Verification and Produce the AWS Change Set

**Files:**
- Modify only files required by failed verification.

**Interfaces:**
- Produces: passing test/build/image/synth results
- Produces: reviewed `cdk diff`
- Does not deploy

- [ ] **Step 1: Run repository verification**

```powershell
npm test -- --runInBand
npm run build
docker build -t medexa-api:live-be .
```

- [ ] **Step 2: Run infrastructure verification**

```powershell
Set-Location infra
npm ci
npm test
npm run build
npx cdk synth --all -c imageTag=live-be
```

- [ ] **Step 3: Refresh AWS login if needed**

```powershell
aws login --region us-east-1
aws sts get-caller-identity
```

Require account `732681370746` and region `us-east-1`.

- [ ] **Step 4: Bootstrap CDK only after user approval**

```powershell
cdk bootstrap aws://732681370746/us-east-1
```

- [ ] **Step 5: Produce and review diff**

```powershell
npx cdk diff --all -c imageTag=live-be
```

Review IAM changes, public resources, deletion policies, secret handling, and cost-bearing resources. Present the diff summary to the user.

- [ ] **Step 6: Stop at deployment approval gate**

Do not run `cdk deploy`, push `live-be`, create GitHub variables, or run migrations until the user explicitly approves the reviewed diff.

---

### Task 9: Deploy and Verify After Explicit Approval

**Files:**
- No source changes unless deployment reveals a defect.

**Interfaces:**
- Produces: live API URL, Cognito identifiers, ECR URI, OIDC role ARN

- [ ] **Step 1: Deploy foundation**

```powershell
npx cdk deploy MedexaDevFoundation
```

- [ ] **Step 2: Build and push initial image**

Authenticate Docker to ECR, tag `medexa-api:live-be` with the foundation output repository URI, and push `live-be`.

- [ ] **Step 3: Deploy application**

```powershell
npx cdk deploy MedexaDevApp -c imageTag=live-be
```

- [ ] **Step 4: Run database initialization**

Run the output migration task in private app subnets with the ECS security group and wait for exit code 0.

- [ ] **Step 5: Verify service**

Require:

- ECS service stable.
- ALB target healthy.
- Public readiness HTTP 200.
- Protected route HTTP 401 without token.
- Database health configured.

- [ ] **Step 6: Configure GitHub**

Add repository variables for account, region, role ARN, and stack outputs. Push only after the user explicitly requests it.

- [ ] **Step 7: Return deployment handoff**

Provide API URL, health URL, Cognito pool/client/issuer, CloudWatch log group, ECS service, ECR repository, rollback command, and synthetic-only warning.
