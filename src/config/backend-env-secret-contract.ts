import { randomBytes } from 'node:crypto';

export const BACKEND_ENV_SECRET_NAME = 'medexa/dev/backend-env';

export const BACKEND_ENV_SECRET_DEFAULTS = {
  NODE_ENV: 'development',
  PORT: '3000',
  API_PREFIX: 'api/v1',
  CORS_ALLOWED_ORIGINS: '*',
  BEDROCK_SONNET_MODEL_ID: 'anthropic.claude-sonnet-4-20250514-v1:0',
  BEDROCK_HAIKU_MODEL_ID: 'anthropic.claude-haiku-4-20250514-v1:0',
  BEDROCK_GUARDRAIL_ID: '',
  BEDROCK_GUARDRAIL_VERSION: '',
  DB_AUTH_MODE: 'iam',
  DATABASE_URL: '',
  DB_HOST: 'database-1.cluster-c89cm88wc3gv.us-east-1.rds.amazonaws.com',
  DB_PORT: '5432',
  DB_NAME: 'postgres',
  DB_USER: 'postgres',
  TYPEORM_MIGRATIONS_RUN: 'false',
  PAYER_PROVIDER: 'mock',
  DEPLOYMENT_ENVIRONMENT: 'development',
  ELIGIBILITY_QA_MODE: 'true',
  REDIS_URL: '',
  COGNITO_USER_POOL_ID: '',
  COGNITO_CLIENT_ID: '',
  COGNITO_ISSUER: '',
  STEP_FUNCTIONS_STATE_MACHINE_ARN: '',
  SQS_AGENT_TASKS_URL: '',
  SQS_REMITTANCE_QUEUE_URL: '',
  SQS_REMITTANCE_DLQ_URL: '',
  SQS_APPEAL_GEN_QUEUE_URL: '',
  SQS_APPEAL_GEN_DLQ_URL: '',
  EVENT_BUS_NAME: '',
  EVENT_REMITTANCE_RECEIVED: 'remittance.received',
  EVENT_RECON_TO_APPEAL: 'reconciliation.appeal_handoff',
  RECON_DEFAULT_AGENT_MODE: 'AUTONOMOUS',
  RECON_MATERIALITY_TOLERANCE_AED: '0',
  RECON_ENABLE_QUEUE_CONSUMER: 'false',
  S3_DOCUMENTS_BUCKET: '',
  S3_DOCUMENTS_KMS_KEY_ID: '',
  S3_UPLOAD_URL_EXPIRES_SECONDS: '900',
  S3_MAX_DOCUMENT_BYTES: '26214400',
  DEFAULT_TENANT_HEADER: 'x-tenant-id',
  OPS_ADMIN_USERNAME: 'admin',
} as const;

export const BACKEND_ENV_SECRET_KEYS = [
  ...Object.keys(BACKEND_ENV_SECRET_DEFAULTS),
  'OPS_ADMIN_PASSWORD',
  'PHI_ENCRYPTION_KEY',
  'PHI_HMAC_KEY',
] as const;

export type BackendEnvSecret = Record<
  (typeof BACKEND_ENV_SECRET_KEYS)[number],
  string
>;

export function createInitialBackendEnvSecret(): BackendEnvSecret {
  return {
    ...BACKEND_ENV_SECRET_DEFAULTS,
    OPS_ADMIN_PASSWORD: randomBytes(32).toString('base64url'),
    PHI_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    PHI_HMAC_KEY: randomBytes(32).toString('base64'),
  };
}

export function validateBackendEnvSecretString(
  secretString: string,
): BackendEnvSecret {
  let parsed: unknown;
  try {
    parsed = JSON.parse(secretString);
  } catch {
    throw new Error('Backend environment secret is not valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Backend environment secret must be a JSON object');
  }

  const secret = parsed as Record<string, unknown>;
  const missingKeys = BACKEND_ENV_SECRET_KEYS.filter(
    (key) => !Object.prototype.hasOwnProperty.call(secret, key),
  );
  if (missingKeys.length > 0) {
    throw new Error(
      `Backend environment secret is missing required keys: ${missingKeys.join(', ')}`,
    );
  }

  const nonStringKeys = BACKEND_ENV_SECRET_KEYS.filter(
    (key) => typeof secret[key] !== 'string',
  );
  if (nonStringKeys.length > 0) {
    throw new Error(
      `Backend environment secret keys must contain string values: ${nonStringKeys.join(', ')}`,
    );
  }

  if (secret.OPS_ADMIN_USERNAME !== 'admin') {
    throw new Error(
      'Backend environment secret key OPS_ADMIN_USERNAME must use the configured administrator name',
    );
  }

  validateGeneratedValue(secret, 'OPS_ADMIN_PASSWORD', 'base64url', 32);
  validateGeneratedValue(secret, 'PHI_ENCRYPTION_KEY', 'base64', 32);
  validateGeneratedValue(secret, 'PHI_HMAC_KEY', 'base64', 32);

  if (
    new Set([
      secret.OPS_ADMIN_PASSWORD,
      secret.PHI_ENCRYPTION_KEY,
      secret.PHI_HMAC_KEY,
    ]).size !== 3
  ) {
    throw new Error(
      'Backend environment secret generated credential keys must contain independent values',
    );
  }

  return secret as BackendEnvSecret;
}

function validateGeneratedValue(
  secret: Record<string, unknown>,
  key: string,
  encoding: BufferEncoding,
  byteLength: number,
): void {
  const value = secret[key] as string;
  const canonicalValue = Buffer.from(value, encoding).toString(encoding);
  if (
    Buffer.from(value, encoding).length !== byteLength ||
    canonicalValue !== value
  ) {
    throw new Error(
      `Backend environment secret key ${key} must contain a high-entropy generated value`,
    );
  }
}
