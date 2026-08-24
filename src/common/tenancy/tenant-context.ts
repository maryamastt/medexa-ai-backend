import { AsyncLocalStorage } from 'async_hooks';

export type TenantContextStore = {
  tenantId: string | null;
};

/**
 * Request-scoped tenant context (Nest equivalent of Django app.current_tenant / RLS GUC).
 * Middleware sets tenantId; services read via getCurrentTenantId().
 */
export const tenantContextStorage = new AsyncLocalStorage<TenantContextStore>();

export function getCurrentTenantId(): string | null {
  return tenantContextStorage.getStore()?.tenantId ?? null;
}

export function requireCurrentTenantId(): string {
  const tid = getCurrentTenantId();
  if (!tid) {
    throw new Error('TENANT_REQUIRED: app.currentTenant is not set for this request.');
  }
  return tid;
}

export function runWithTenant<T>(tenantId: string | null, fn: () => T): T {
  return tenantContextStorage.run({ tenantId }, fn);
}
