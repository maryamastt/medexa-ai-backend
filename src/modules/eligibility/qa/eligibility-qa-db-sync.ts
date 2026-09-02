/** Sync TypeORM accounts rows into Prisma `tenant` / `app_user` for clinical FKs. */

export type QaDbQueryRunner = {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
};

export async function ensurePrismaTenantRow(
  manager: QaDbQueryRunner,
  row: { id: string; name: string; slug: string; status: string },
): Promise<void> {
  await manager.query(
    `INSERT INTO tenant (id, name, slug, status, region, settings, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'me-central-1', '{}'::jsonb, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       slug = EXCLUDED.slug,
       status = EXCLUDED.status,
       updated_at = NOW()`,
    [row.id, row.name, row.slug, row.status],
  );
}

export async function ensureAppUserRow(
  manager: QaDbQueryRunner,
  row: {
    id: string;
    tenantId: string;
    cognitoSub: string;
    email: string;
    displayName: string;
  },
  createdBy = 'eligibility-qa-seed',
): Promise<string> {
  const saved = (await manager.query(
    `INSERT INTO app_user (
      id, tenant_id, cognito_sub, email, display_name, status,
      mfa_enabled, created_by, updated_by, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, 'ACTIVE', false, $6, $6, NOW(), NOW())
    ON CONFLICT (cognito_sub) DO UPDATE SET
      tenant_id = EXCLUDED.tenant_id,
      email = EXCLUDED.email,
      display_name = EXCLUDED.display_name,
      status = EXCLUDED.status,
      updated_at = NOW()
    RETURNING id::text AS id`,
    [row.id, row.tenantId, row.cognitoSub, row.email, row.displayName, createdBy],
  )) as Array<{ id: string }>;
  return saved[0]?.id ?? row.id;
}
