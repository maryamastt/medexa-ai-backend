# Aurora Express IAM Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the NestJS ECS development service to the existing Aurora Express cluster with short-lived IAM tokens, then deploy and verify the health-only API.

**Architecture:** Aurora Express remains manually managed outside CloudFormation. CDK passes non-secret database metadata to ECS and grants its task role one exact `rds-db:connect` permission. A focused PostgreSQL pool-config helper gives `pg` an asynchronous AWS RDS signer callback so every new connection receives a fresh token.

**Tech Stack:** NestJS 11, TypeScript 5.8, Prisma 7 with `@prisma/adapter-pg`, `pg` 8, AWS SDK v3 RDS Signer, AWS CDK v2, ECS Fargate, Aurora PostgreSQL Express.

## Global Constraints

- Region is `us-east-1`.
- Existing cluster identifier is `database-1`.
- Existing cluster endpoint is `database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com`.
- Existing cluster resource ID is `cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM`.
- Temporary database and user are both `postgres`.
- Authentication is IAM only and TLS certificate validation is required.
- Never store or log an IAM token.
- API Gateway exposes only `/`, `/api/v1/health`, and `/api/v1/health/ready`.
- This deployment is synthetic-data-only and must not process PHI.
- Do not create Git commits unless the user explicitly requests them.

---

## File Map

- Create `src/infrastructure/prisma/database-pool-config.ts`: pure database configuration and IAM-token pool factory.
- Create `src/infrastructure/prisma/database-pool-config.spec.ts`: focused password and IAM configuration tests.
- Modify `src/infrastructure/prisma/prisma.service.ts`: consume the pool factory without handling authentication details.
- Modify `src/config/configuration.ts`: expose IAM database settings and recognize IAM mode as configured.
- Modify `.env.example`: document local password mode and AWS IAM mode.
- Modify `package.json` and `package-lock.json`: add `@aws-sdk/rds-signer`.
- Modify `infra/lib/medexa-dev-stack.ts`: remove private Aurora creation, pass Express metadata, and grant exact IAM access.

### Task 1: Add testable PostgreSQL IAM pool configuration

**Files:**
- Create: `src/infrastructure/prisma/database-pool-config.ts`
- Create: `src/infrastructure/prisma/database-pool-config.spec.ts`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Produces: `DatabaseSettings`
- Produces: `isDatabaseConfigured(settings: DatabaseSettings): boolean`
- Produces: `createDatabasePoolConfig(settings: DatabaseSettings, signerFactory?: RdsSignerFactory): PoolConfig`
- Produces: `RdsSignerFactory`

- [ ] **Step 1: Install the official signer package**

Run from `D:\Medexa\medexa-ai-backend`:

```powershell
npm install @aws-sdk/rds-signer
```

Expected: `package.json` and `package-lock.json` contain `@aws-sdk/rds-signer`.

- [ ] **Step 2: Write failing pool configuration tests**

Create `src/infrastructure/prisma/database-pool-config.spec.ts`:

```typescript
import {
  createDatabasePoolConfig,
  isDatabaseConfigured,
  type DatabaseSettings,
} from './database-pool-config';

describe('database pool configuration', () => {
  it('preserves the local static-password connection URL', () => {
    const settings: DatabaseSettings = {
      authMode: 'password',
      url: 'postgresql://medexa:medexa@localhost:5432/medexa',
      region: 'us-east-1',
    };

    expect(isDatabaseConfigured(settings)).toBe(true);
    expect(createDatabasePoolConfig(settings)).toMatchObject({
      connectionString: settings.url,
      connectionTimeoutMillis: 5000,
      max: 10,
    });
  });

  it('uses a fresh IAM token callback and verified TLS', async () => {
    const getAuthToken = jest.fn().mockResolvedValue('temporary-token');
    const signerFactory = jest.fn().mockReturnValue({ getAuthToken });
    const settings: DatabaseSettings = {
      authMode: 'iam',
      host: 'database.example.us-east-1.rds.amazonaws.com',
      port: 5432,
      name: 'postgres',
      user: 'postgres',
      region: 'us-east-1',
    };

    const poolConfig = createDatabasePoolConfig(settings, signerFactory);
    const password = poolConfig.password;

    expect(signerFactory).toHaveBeenCalledWith({
      hostname: settings.host,
      port: 5432,
      username: 'postgres',
      region: 'us-east-1',
    });
    expect(typeof password).toBe('function');
    await expect(
      (password as () => Promise<string>)(),
    ).resolves.toBe('temporary-token');
    expect(poolConfig.ssl).toEqual({ rejectUnauthorized: true });
  });

  it('rejects incomplete IAM settings', () => {
    const settings: DatabaseSettings = {
      authMode: 'iam',
      host: 'database.example.us-east-1.rds.amazonaws.com',
      region: 'us-east-1',
    };

    expect(isDatabaseConfigured(settings)).toBe(false);
    expect(() => createDatabasePoolConfig(settings)).toThrow(
      'Incomplete IAM database configuration',
    );
  });
});
```

- [ ] **Step 3: Run the focused test and confirm it fails**

```powershell
npm test -- --runInBand src/infrastructure/prisma/database-pool-config.spec.ts
```

Expected: FAIL because `database-pool-config.ts` does not exist.

- [ ] **Step 4: Implement the pool configuration boundary**

Create `src/infrastructure/prisma/database-pool-config.ts`:

```typescript
import { Signer } from '@aws-sdk/rds-signer';
import type { PoolConfig } from 'pg';

export interface DatabaseSettings {
  authMode: 'password' | 'iam';
  url?: string;
  host?: string;
  port?: number;
  name?: string;
  user?: string;
  region: string;
}

interface RdsSigner {
  getAuthToken(): Promise<string>;
}

export type RdsSignerFactory = (options: {
  hostname: string;
  port: number;
  username: string;
  region: string;
}) => RdsSigner;

const defaultSignerFactory: RdsSignerFactory = (options) =>
  new Signer(options);

export function isDatabaseConfigured(settings: DatabaseSettings): boolean {
  if (settings.authMode === 'password') return Boolean(settings.url);
  return Boolean(
    settings.host &&
      settings.port &&
      settings.name &&
      settings.user &&
      settings.region,
  );
}

export function createDatabasePoolConfig(
  settings: DatabaseSettings,
  signerFactory: RdsSignerFactory = defaultSignerFactory,
): PoolConfig {
  const common = {
    connectionTimeoutMillis: 5000,
    max: settings.authMode === 'iam' ? 5 : 10,
  };

  if (settings.authMode === 'password') {
    if (!settings.url) {
      throw new Error('Missing static database URL');
    }
    return { ...common, connectionString: settings.url };
  }

  if (!isDatabaseConfigured(settings)) {
    throw new Error('Incomplete IAM database configuration');
  }

  const signer = signerFactory({
    hostname: settings.host!,
    port: settings.port!,
    username: settings.user!,
    region: settings.region,
  });

  return {
    ...common,
    host: settings.host,
    port: settings.port,
    database: settings.name,
    user: settings.user,
    password: () => signer.getAuthToken(),
    ssl: { rejectUnauthorized: true },
  };
}
```

- [ ] **Step 5: Run the focused test**

```powershell
npm test -- --runInBand src/infrastructure/prisma/database-pool-config.spec.ts
```

Expected: PASS with 3 tests.

### Task 2: Connect PrismaService through the IAM-aware pool

**Files:**
- Modify: `src/config/configuration.ts`
- Modify: `src/infrastructure/prisma/prisma.service.ts`
- Modify: `.env.example`
- Test: `src/infrastructure/prisma/database-pool-config.spec.ts`

**Interfaces:**
- Consumes: `DatabaseSettings`, `isDatabaseConfigured`, and `createDatabasePoolConfig` from Task 1.
- Produces: Nest configuration key `database` matching `DatabaseSettings`.

- [ ] **Step 1: Extend configuration with explicit authentication mode**

Replace the `database` configuration object in `src/config/configuration.ts` with:

```typescript
  database: {
    authMode:
      process.env.DB_AUTH_MODE === 'iam'
        ? ('iam' as const)
        : ('password' as const),
    url: buildDatabaseUrl(process.env),
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT ?? '5432'),
    name: process.env.DB_NAME,
    user: process.env.DB_USER,
    region: process.env.AWS_REGION ?? 'me-central-1',
  },
```

- [ ] **Step 2: Refactor PrismaService to use the pool factory**

Update imports and replace the URL-specific configuration in
`src/infrastructure/prisma/prisma.service.ts`:

```typescript
import {
  createDatabasePoolConfig,
  isDatabaseConfigured,
  type DatabaseSettings,
} from './database-pool-config';
```

Add the settings accessor:

```typescript
  private get databaseSettings(): DatabaseSettings {
    return (
      this.config.get<DatabaseSettings>('database') ?? {
        authMode: process.env.DB_AUTH_MODE === 'iam' ? 'iam' : 'password',
        url: buildDatabaseUrl(process.env),
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT ?? '5432'),
        name: process.env.DB_NAME,
        user: process.env.DB_USER,
        region: process.env.AWS_REGION ?? 'me-central-1',
      }
    );
  }
```

Change `enabled` to:

```typescript
  get enabled(): boolean {
    return isDatabaseConfigured(this.databaseSettings) && !process.env.JEST_WORKER_ID;
  }
```

Change the pool construction in `onModuleInit` to:

```typescript
    this.pool = new Pool(createDatabasePoolConfig(this.databaseSettings));
```

Remove the obsolete local `url` variable and URL-specific `new Pool` object.

- [ ] **Step 3: Document both connection modes**

Replace the database section in `.env.example` with:

```dotenv
# PostgreSQL — local static-password mode
DB_AUTH_MODE=password
DATABASE_URL=postgresql://medexa:medexa@localhost:5432/medexa

# Aurora Express — AWS IAM-only mode (do not set DATABASE_URL or DB_PASSWORD)
# DB_AUTH_MODE=iam
# DB_HOST=database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com
# DB_PORT=5432
# DB_NAME=postgres
# DB_USER=postgres
TYPEORM_MIGRATIONS_RUN=false
```

- [ ] **Step 4: Run focused tests and production build**

```powershell
npm test -- --runInBand src/infrastructure/prisma/database-pool-config.spec.ts
npm run build
```

Expected: focused tests PASS and Nest build exits with code 0.

### Task 3: Point ECS at the external Express cluster

**Files:**
- Modify: `infra/lib/medexa-dev-stack.ts`

**Interfaces:**
- Consumes: Express endpoint and cluster resource ID from Global Constraints.
- Produces: ECS environment for `DB_AUTH_MODE=iam`.
- Produces: exact task-role permission for `rds-db:connect`.

- [ ] **Step 1: Remove private Aurora resources**

In `infra/lib/medexa-dev-stack.ts`:

- Remove the `aws-cdk-lib/aws-rds` import; keep `Duration` for health checks.
- Remove `DatabaseSecurityGroup`.
- Remove its ingress rule.
- Remove `rds.DatabaseCluster`.
- Remove `databaseSecret` validation.
- Remove the ECS `secrets` block.
- Remove `DatabaseSecretArn`.

Keep the isolated subnet because it remains part of the target network skeleton.

- [ ] **Step 2: Add exact IAM database access**

Import IAM:

```typescript
import * as iam from 'aws-cdk-lib/aws-iam';
```

After creating `taskDefinition`, add:

```typescript
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${this.region}:${this.account}:dbuser:cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM/postgres`,
        ],
      }),
    );
```

- [ ] **Step 3: Add non-secret Express settings to the container**

Add these entries to the existing container `environment` object:

```typescript
        DB_AUTH_MODE: 'iam',
        DB_HOST:
          'database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com',
        DB_PORT: '5432',
        DB_NAME: 'postgres',
        DB_USER: 'postgres',
```

Increase `startPeriod` from 60 to 180 seconds so a zero-ACU database can
resume before ECS marks the task unhealthy:

```typescript
        startPeriod: Duration.seconds(180),
```

Keep the `Duration` import because health checks still require it.

- [ ] **Step 4: Build and synthesize infrastructure**

Run from `D:\Medexa\medexa-ai-backend\infra`:

```powershell
npm run build
npx cdk synth
```

Expected: both commands exit with code 0.

- [ ] **Step 5: Inspect the synthesized security boundary**

Run:

```powershell
rg "AWS::RDS::DBCluster|rds-db:connect|cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM|DB_AUTH_MODE" cdk.out\MedexaDevStack.template.json
```

Expected:

- No `AWS::RDS::DBCluster` match.
- One `rds-db:connect` policy using the exact cluster/user ARN.
- ECS environment contains `DB_AUTH_MODE=iam`.

### Task 4: Clean the failed stack and deploy

**Files:**
- No source files.

**Interfaces:**
- Consumes: synthesized `MedexaDevStack`.
- Produces: live API Gateway root, readiness, and database health URLs.

- [ ] **Step 1: Confirm AWS identity and database state**

```powershell
aws sts get-caller-identity
aws rds describe-db-clusters --db-cluster-identifier database-1 --region us-east-1 --query "DBClusters[0].[Status,Endpoint,DbClusterResourceId]" --output table
```

Expected: account `732681370746`; database status `available`.

- [ ] **Step 2: Discover and delete the failed VPC Link**

```powershell
$VpcLinkId = aws cloudformation describe-stack-resource --stack-name MedexaDevStack --logical-resource-id ApiVpcLinkBD942E2B --region us-east-1 --query "StackResourceDetail.PhysicalResourceId" --output text
if ($VpcLinkId -and $VpcLinkId -ne "None") {
  aws apigatewayv2 delete-vpc-link --vpc-link-id $VpcLinkId --region us-east-1
}
```

Expected: deletion request succeeds, or `NotFoundException` confirms it is
already absent.

- [ ] **Step 3: Delete the failed CloudFormation stack**

```powershell
aws cloudformation delete-stack --stack-name MedexaDevStack --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name MedexaDevStack --region us-east-1
```

Expected: waiter exits with code 0. If deletion still fails only on
`ApiVpcLinkBD942E2B`, repeat deletion while retaining that logical resource:

```powershell
aws cloudformation delete-stack --stack-name MedexaDevStack --retain-resources ApiVpcLinkBD942E2B --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name MedexaDevStack --region us-east-1
```

- [ ] **Step 4: Perform mandatory local deployment checks**

Run from repository root:

```powershell
npm run build
docker build -t medexa-api:express-iam .
```

Run from `infra`:

```powershell
npm run build
npx cdk synth
```

Expected: all four commands exit with code 0.

- [ ] **Step 5: Deploy**

Run from `infra`:

```powershell
npx cdk deploy --require-approval never
```

Expected: `MedexaDevStack` reaches `CREATE_COMPLETE` and prints `ApiUrl` and
`HealthUrl`.

- [ ] **Step 6: Verify the live service**

```powershell
$ApiUrl = aws cloudformation describe-stacks --stack-name MedexaDevStack --region us-east-1 --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue" --output text
Invoke-RestMethod "$ApiUrl/api/v1/health/ready"
Invoke-RestMethod "$ApiUrl/api/v1/health"
```

Expected:

- Readiness returns `status: ok`, `prisma: true`, and region `us-east-1`.
- Health returns `prisma.status: up` and `configured: true`.

If ECS does not stabilize, inspect:

```powershell
aws ecs describe-services --cluster medexa-dev --services medexa-dev-api --region us-east-1 --query "services[0].events[0:10].[createdAt,message]" --output table
aws logs tail /medexa/dev/api --since 30m --region us-east-1
```

Do not print or log generated IAM authentication tokens.
