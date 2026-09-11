import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';
import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Demo / fixture seed tenant UUID used for testing and database bootstrapping (not a fallback). */
export const DEV_TENANT_UUID = '00000000-0000-4000-8000-000000000001';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && UUID_RE.test(value));
}

export type TenantStore = {
  tenantId?: string | null;
  userId?: string;
  role?: string;
  tx?: Prisma.TransactionClient;
};

export const tenantAls = new AsyncLocalStorage<TenantStore>();

/** Alias used by the HTTP tenant middleware. */
export const tenantContextStorage = tenantAls;

export function currentTenantId(): string | undefined {
  return tenantAls.getStore()?.tenantId ?? undefined;
}

/** FHIR + mappers; null when ALS has no tenant. */
export function getCurrentTenantId(): string | null {
  return currentTenantId() ?? null;
}

export function requireCurrentTenantId(): string {
  const id = currentTenantId();
  if (!id) {
    throw new Error('tenant context required');
  }
  return id;
}

export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return tenantAls.run({ tenantId }, fn);
}

/** Deterministic UUID from a seed (spine upserts). */
export function uuidFromSeed(seed: string): string {
  const h = createHash('sha256').update(seed).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Fallback tenant UUID strictly activated for production through an environment variable.
 * Activated in production (NODE_ENV=production) or when PRODUCTION_FALLBACK_TENANT_ID / PROD_FALLBACK_TENANT_ID is provided.
 */
export function getProductionFallbackTenantId(): string | null {
  const isProd = (process.env.NODE_ENV ?? '').toLowerCase() === 'production';
  const configured =
    process.env.PRODUCTION_FALLBACK_TENANT_ID?.trim() ||
    process.env.PROD_FALLBACK_TENANT_ID?.trim() ||
    process.env.FALLBACK_TENANT_ID?.trim();

  if (!configured || !isUuid(configured)) {
    return null;
  }

  if (isProd || process.env.PRODUCTION_FALLBACK_TENANT_ID || process.env.PROD_FALLBACK_TENANT_ID) {
    return configured;
  }

  return null;
}

/** Prefer request ALS/header tenant over user home tenant (check-in + patient lookup). */
export function resolveRequestTenantId(opts: {
  userTenantId?: string | null;
  headerTenant?: string | null;
}): string {
  for (const candidate of [
    currentTenantId(),
    opts.headerTenant,
    opts.userTenantId,
    getProductionFallbackTenantId(),
  ]) {
    if (candidate && isUuid(candidate)) return candidate.trim();
  }
  throw new ForbiddenException('tenant context required');
}

export function isPublicApiPath(url: string): boolean {
  const path = (url.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  if (path === '/') return true;
  if (path === '/health' || path.endsWith('/health') || path.includes('/health/')) {
    return true;
  }
  // /ops is exempt from application AuthGuard/tenant identity, but OpsAuthGuard
  // (HTTP Basic) still rejects unauthenticated access — see ops-auth.guard.spec.ts.
  if (path === '/ops' || path.endsWith('/ops') || path.includes('/ops/')) {
    return true;
  }
  if (path.includes('/api/docs')) return true;
  // Local/dev document byte upload mimics S3 presigned PUT (no auth headers).
  if (/\/encounters\/[^/]+\/documents\/[^/]+\/content$/i.test(path)) {
    return true;
  }
  return false;
}
