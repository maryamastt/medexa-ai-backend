# Aurora Express IAM Integration Design

## Goal

Connect the temporary `us-east-1` ECS development deployment to the existing
Aurora PostgreSQL Express cluster `database-1` using IAM-only authentication.
Keep API Gateway limited to the root and health endpoints.

This is a synthetic-data development setup. Aurora Express has an internet
access gateway and no private VPC attachment, so it must not hold PHI.

## Existing Database

- Cluster identifier: `database-1`
- Endpoint: `database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com`
- Cluster resource ID: `cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM`
- Region: `us-east-1`
- Port: `5432`
- Database: `postgres`
- Temporary database user: `postgres`
- Authentication: IAM only
- TLS: required

The endpoint and resource ID are deployment metadata, not credentials. No
database password or generated IAM token is stored in source control,
CloudFormation, ECS environment variables, or Secrets Manager.

## Infrastructure Changes

The CDK stack will stop creating a private `rds.DatabaseCluster`, its subnet
group, database security-group rule, generated secret, and database outputs.
The manually created Express cluster remains outside CloudFormation ownership.

The ECS task receives these non-secret environment values:

- `DB_AUTH_MODE=iam`
- `DB_HOST`
- `DB_PORT=5432`
- `DB_NAME=postgres`
- `DB_USER=postgres`
- `AWS_REGION=us-east-1`

The task role receives only:

```text
rds-db:connect
arn:aws:rds-db:us-east-1:732681370746:dbuser:cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM/postgres
```

The VPC, ECS service, internal ALB, VPC Link, and health-only HTTP API remain.
The ECS task uses its private subnet NAT path to reach the Express internet
access gateway.

## Application Changes

Add the AWS SDK v3 RDS signer package. In IAM mode, `PrismaService` will build
the PostgreSQL pool from discrete settings rather than a password URL.

The pool password is an asynchronous callback that asks `Signer` for a fresh
IAM authentication token whenever `pg` opens a new connection. Connections
use TLS certificate validation. The existing static-password path remains
available for local Docker PostgreSQL and the future private Aurora cluster.

The application must never log the generated token or a connection string
containing credentials.

## Runtime and Failure Behavior

Application startup attempts the initial Prisma connection. Missing IAM
configuration, denied `rds-db:connect`, TLS failures, or database
unavailability fail startup instead of silently reporting a healthy service.

`GET /api/v1/health` performs `SELECT 1` and reports database connectivity.
`GET /api/v1/health/ready` remains a lightweight process-readiness endpoint.
Business routes remain unreachable through API Gateway.

The Express minimum capacity is zero, so the first connection after a pause
can be slower while Aurora resumes. ECS startup and ALB health timing must
allow for that resume delay.

## Deployment Sequence

1. Remove the failed CloudFormation stack and any orphaned API Gateway VPC
   Link.
2. Build the Nest application.
3. Build the container image and synthesize the CDK template.
4. Deploy the stack.
5. Verify the root, readiness, and database-aware health endpoints.

## Verification

Verification is intentionally limited to deployment-critical checks:

- Focused tests for static-password and IAM pool configuration.
- Nest production build.
- CDK TypeScript build and synth.
- Docker image build.
- Live readiness and database health requests.

## Migration Path

This setup is temporary. Before handling PHI or enabling business routes:

1. Upgrade the AWS account plan.
2. Provision Aurora in isolated VPC subnets with customer-managed encryption.
3. Create separate migrator and least-privilege application database roles.
4. Replace the `postgres` ECS identity with the application role.
5. Enable RLS and apply tenant-scoped migrations.
6. Remove the Express cluster.
