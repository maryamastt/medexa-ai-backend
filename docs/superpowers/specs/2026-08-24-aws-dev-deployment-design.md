# Medexa AWS Dev Deployment Design

## Goal

Deploy the NestJS backend from the `live-be` branch to an isolated AWS development environment in `us-east-1`, using synthetic data only. The first release must expose an unauthenticated health endpoint, protect application routes with Cognito JWTs, connect to Aurora PostgreSQL, and support repeatable GitHub Actions deployments without long-lived AWS credentials.

## Scope

The first deployment includes:

- One AWS CDK TypeScript application in `infra/`.
- Amazon ECR for the backend image.
- A two-AZ VPC with one NAT Gateway for development.
- Private ECS Fargate tasks running one 0.5 vCPU / 1 GB API container.
- An internal Application Load Balancer.
- API Gateway HTTP API using a VPC Link to the internal ALB.
- Aurora PostgreSQL 16 Serverless v2 with a 0.5–2 ACU range.
- Secrets Manager for separate migrator/application database credentials and synthetic-development cryptographic keys.
- A Cognito user pool and public PKCE app client.
- CloudWatch application logs with 90-day retention.
- GitHub Actions OIDC restricted to `samsidd/medexa-ai-backend` and branch `live-be`.
- A controlled one-off database initialization task.

The first deployment defers Redis, SQS, EventBridge, Step Functions, Bedrock invocation, S3 document storage, FHIR infrastructure, WAF, custom domains, federation, and production multi-AZ scaling. The application already treats most of these integrations as optional when their environment variables are unset.

## Residency and Safety Boundary

This environment is temporary non-production infrastructure because the required UAE region is unavailable. It must use only synthetic test data.

- `AWS_REGION=us-east-1`
- `DEPLOYMENT_ENVIRONMENT=development`
- `PAYER_PROVIDER=mock`
- `ELIGIBILITY_QA_MODE=true`
- No real patient, payer, EDCH/DHPO, or production backup data.
- Bedrock is disabled in this phase.
- The stack is tagged `project=medexa`, `environment=dev`, and `data-classification=synthetic-only`.

## Architecture

Two CDK stacks keep the bootstrap boundary small:

1. `MedexaDevFoundationStack`
   - ECR repository.
   - GitHub OIDC provider.
   - GitHub deployment role restricted by repository and branch.

2. `MedexaDevAppStack`
   - VPC, subnets, NAT Gateway, and security groups.
- Aurora cluster, generated administrator secret, and generated application-role secret.
   - Cognito user pool and app client.
   - ECS cluster, task definition, service, and log group.
   - Internal ALB, target group, and listener.
   - API Gateway HTTP API, VPC Link, routes, and JWT authorizer.
   - One-off database initialization task definition.

The first local CDK deployment creates both stacks. Thereafter, GitHub Actions assumes the OIDC role, builds and pushes the Docker image, deploys the application stack, runs database initialization when explicitly requested, and checks the public health route.

## Request Flow

Public health flow:

1. Client calls `GET /api/v1/health` or `GET /api/v1/health/ready`.
2. API Gateway uses explicit unauthenticated health routes.
3. VPC Link forwards the request to the internal ALB.
4. The ALB forwards to the Fargate task on port 3000.
5. Application guards recognize the route as public.

Protected API flow:

1. Client sends a Cognito access token.
2. API Gateway JWT authorizer validates issuer and audience.
3. The ALB forwards the `Authorization` header to Fargate.
4. The NestJS authentication guard validates the JWT again against Cognito JWKS.
5. The guard loads the user by Cognito subject and verifies that the token `tenant_id` matches the database tenant.
6. Tenant middleware and the database layer set request-local tenant context.

## Application Prerequisites

The current repository cannot be safely exposed unchanged:

- `AuthGuard` trusts `x-user-sub`, which is development-only.
- Global authentication and tenant guards currently block health routes.
- `CognitoAuthGuard` exists but is not wired into the global authentication flow.
- Docker has no `.dockerignore`.
- Runtime database configuration expects a single `DATABASE_URL`, while ECS should inject individual secret JSON fields.
- Prisma has no committed base migration; TypeORM contains only additive eligibility migrations.

The deployment branch will:

- Add one public-route helper/decorator and make authentication and tenant guards bypass only root, health, Swagger, and OpenID discovery routes.
- Replace `x-user-sub` trust with Cognito JWT verification when `COGNITO_ISSUER` is configured.
- Keep header simulation available only when `NODE_ENV=development` and Cognito is unset.
- Build database connection settings from `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`, while preserving local `DATABASE_URL`.
- Add `.dockerignore`.
- Add a production migration command that runs compiled TypeORM migrations.
- Use `prisma db push` only for this disposable synthetic development database to establish the current base schema, followed by additive TypeORM migrations. Production requires a reviewed baseline migration before UAE deployment.

## Network and Access Controls

- ECS tasks have no public IP.
- Aurora is placed in isolated data subnets and is not publicly accessible.
- The ALB is internal.
- API Gateway is the only public API entry point.
- ALB security group accepts listener traffic only from the VPC Link security group.
- ECS security group accepts port 3000 only from the ALB security group.
- Aurora security group accepts port 5432 only from the ECS security group.
- One NAT Gateway supports image pulls and external AWS endpoints for development.
- No port 3000, 5432, or 6379 is exposed publicly.

## IAM and Secrets

The ECS execution role receives only image-pull, log-write, and named-secret read permissions. The API task can read only the application database secret and synthetic cryptographic keys. The one-off database initialization task can additionally read the Aurora administrator secret. The application task role receives only permissions needed by enabled integrations; Bedrock, SQS, S3, EventBridge, and Step Functions permissions are absent in phase one.

The GitHub OIDC trust condition is restricted to:

`repo:samsidd/medexa-ai-backend:ref:refs/heads/live-be`

GitHub stores only non-secret repository variables for region, account ID, role ARN, stack name, cluster name, and service name. No AWS access key or secret access key is created.

Secrets Manager stores:

- Aurora-generated administrator/migrator credentials, available only to the initialization task.
- Generated `medexa_app` credentials, available to both initialization and API tasks.
- A generated synthetic-development PHI encryption key.
- A generated synthetic-development PHI HMAC key.

Secrets are injected into ECS and are never written to GitHub, CloudFormation outputs, or logs.

## Database Initialization

Database setup runs as an ECS one-off task in the same private subnets and security group as the API:

1. Assemble the administrator connection in process memory from the Aurora-generated secret.
2. Enable `pgcrypto` and `vector`.
3. Run `prisma db push` for the disposable development baseline as the administrator.
4. Run compiled TypeORM migrations as the administrator.
5. Create/update the non-owner `medexa_app` login from its generated secret.
6. Grant only schema usage and application DML/sequence permissions.
7. Enable and force RLS on every application table containing `tenant_id`.
8. Create a tenant isolation policy based on `current_setting('app.tenant_id', true)`.
9. Exit non-zero on any failure without logging either connection string.

The API service deployment waits for successful initialization during the first release. Later releases run migrations only when schema changes require them.

## Deployment Pipeline

The workflow triggers on pushes to `live-be` and manual dispatch:

1. Check out the repository.
2. Assume the AWS deployment role using GitHub OIDC.
3. Install Node dependencies and run tests/build.
4. Build the Docker image.
5. Push immutable commit-SHA and branch tags to ECR.
6. Deploy the CDK application stack with the new image tag.
7. Optionally run the migration task for manual dispatches.
8. Wait for ECS service stability.
9. Call the public readiness endpoint.

The initial foundation and application deployment remains local because the OIDC role does not exist before the first foundation deployment.

## Failure Handling

- Docker build, test, CDK synth, or CDK diff failures stop before AWS mutation.
- CloudFormation rollback remains enabled.
- ECS deployment circuit breaker rolls back unhealthy service deployments.
- ALB health checks use `/api/v1/health/ready`.
- GitHub Actions fails when ECS does not stabilize or the readiness endpoint is non-2xx.
- Database initialization failure prevents the first application release from being declared ready.
- CloudWatch logs use structured application output and must not contain PHI.

## Verification

Before deployment:

- `npm test`
- `npm run build`
- `docker build`
- CDK unit tests
- `cdk synth`
- `cdk diff`

After deployment:

- Both CloudFormation stacks reach `CREATE_COMPLETE`.
- One Fargate task is running and the target group is healthy.
- Public readiness returns 200 without a token.
- A protected route returns 401 without a token.
- A Cognito token reaches the application guard.
- Database health reports configured and available.
- GitHub Actions can assume the OIDC role and deploy from `live-be`.

## Explicit Non-Goals

- Production PHI processing outside the UAE.
- Production-grade FHIR, payer, EDCH/DHPO, or Bedrock integration.
- Redis-backed locks or idempotency in phase one.
- Custom domains and ACM certificates before the domain is selected.
- Production HA, multiple NAT Gateways, or more than one API task.
- Manual console-created application resources.
