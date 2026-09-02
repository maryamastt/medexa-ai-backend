export function buildDatabaseUrl(
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  const {
    DB_HOST,
    DB_PORT = '5432',
    DB_NAME,
    DB_USER,
    DB_PASSWORD,
  } = env;
  if (!DB_HOST || !DB_NAME || !DB_USER || !DB_PASSWORD) {
    return undefined;
  }
  return `postgresql://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}@${DB_HOST}:${DB_PORT}/${DB_NAME}?sslmode=require`;
}

export default () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '3000', 10),
  apiPrefix: process.env.API_PREFIX ?? 'api/v1',
  corsAllowedOrigins: process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:3001',
  aws: {
    region: process.env.AWS_REGION ?? 'me-central-1',
  },
  bedrock: {
    /** Claude Sonnet — reasoning / drafting. Never send clear PHI. */
    sonnetModelId: process.env.BEDROCK_SONNET_MODEL_ID,
    /** Claude Haiku — classification. Never send clear PHI. */
    haikuModelId: process.env.BEDROCK_HAIKU_MODEL_ID,
    guardrailId: process.env.BEDROCK_GUARDRAIL_ID,
    guardrailVersion: process.env.BEDROCK_GUARDRAIL_VERSION,
  },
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
    region:
      process.env.AWS_REGION ??
      (process.env.DB_HOST?.includes('us-east-1') ? 'us-east-1' : 'me-central-1'),
  },
  redis: {
    /** Empty → RedisClient stays stub; health skips ping. */
    url: process.env.REDIS_URL || undefined,
  },
  cognito: {
    userPoolId: process.env.COGNITO_USER_POOL_ID,
    clientId: process.env.COGNITO_CLIENT_ID,
    issuer: process.env.COGNITO_ISSUER,
  },
  stepFunctions: {
    stateMachineArn: process.env.STEP_FUNCTIONS_STATE_MACHINE_ARN,
  },
  sqs: {
    agentTasksUrl: process.env.SQS_AGENT_TASKS_URL,
    remittanceQueueUrl: process.env.SQS_REMITTANCE_QUEUE_URL,
    remittanceDlqUrl: process.env.SQS_REMITTANCE_DLQ_URL,
    appealGenQueueUrl: process.env.SQS_APPEAL_GEN_QUEUE_URL,
    appealGenDlqUrl: process.env.SQS_APPEAL_GEN_DLQ_URL,
  },
  s3: {
    documentsBucket: process.env.S3_DOCUMENTS_BUCKET,
    kmsKeyId: process.env.S3_DOCUMENTS_KMS_KEY_ID,
    /** Presigned PUT TTL; default 15 minutes (WP-25). */
    uploadUrlExpiresSeconds: parseInt(
      process.env.S3_UPLOAD_URL_EXPIRES_SECONDS ?? '900',
      10,
    ),
    /** Max declared upload size in bytes (WP-25). */
    maxDocumentBytes: parseInt(
      process.env.S3_MAX_DOCUMENT_BYTES ?? String(25 * 1024 * 1024),
      10,
    ),
  },
  transcribe: {
    dataAccessRoleArn: process.env.TRANSCRIBE_DATA_ACCESS_ROLE_ARN,
  },
  eventBridge: {
    busName: process.env.EVENT_BUS_NAME,
    remittanceReceivedDetailType:
      process.env.EVENT_REMITTANCE_RECEIVED ?? 'remittance.received',
    reconToAppealDetailType:
      process.env.EVENT_RECON_TO_APPEAL ?? 'reconciliation.appeal_handoff',
  },
  reconciliation: {
    defaultAgentMode: process.env.RECON_DEFAULT_AGENT_MODE ?? 'SHADOW',
    materialityToleranceAed: parseFloat(
      process.env.RECON_MATERIALITY_TOLERANCE_AED ?? '0',
    ),
    enableQueueConsumer: process.env.RECON_ENABLE_QUEUE_CONSUMER === 'true',
    allowSyntheticSpine: process.env.RECON_ALLOW_SYNTHETIC_SPINE === 'true',
  },
  tenancy: {
    tenantHeader: process.env.DEFAULT_TENANT_HEADER ?? 'x-tenant-id',
  },
});
