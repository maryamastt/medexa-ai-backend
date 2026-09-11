import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  currentTenantId,
  getProductionFallbackTenantId,
  isUuid,
  tenantAls,
  type TenantStore,
} from './tenant-context';

/**
 * Multi-tenancy helper. Aurora RLS enforces tenant_id at DB layer via app.tenant_id GUC.
 * Requires explicit x-tenant-id UUID header, or falls back to production env variable.
 */
@Injectable()
export class TenancyService {
  constructor(private readonly config: ConfigService) {}

  getTenantHeaderName(): string {
    return this.config.get<string>('tenancy.tenantHeader', 'x-tenant-id');
  }

  resolveTenantId(headers: Record<string, string | string[] | undefined>): string | null {
    const key = this.getTenantHeaderName().toLowerCase();
    const raw = headers[key];
    if (Array.isArray(raw)) return raw[0] ?? null;
    return raw ?? null;
  }

  /**
   * Resolve a UUID tenant id for the request.
   * Prefers request header; falls back to production environment variable if configured.
   */
  resolveForRequest(opts?: {
    headerTenant?: string | null;
    jwtTenant?: string | null;
  }): string {
    const candidate = opts?.headerTenant ?? opts?.jwtTenant;
    if (candidate && isUuid(candidate)) {
      return candidate.trim();
    }
    if (candidate) {
      throw new ForbiddenException('tenant_id must be a UUID');
    }
    const fallback = getProductionFallbackTenantId();
    if (fallback) {
      return fallback;
    }
    throw new ForbiddenException('tenant context required');
  }

  requireTenantId(): string {
    const fromAls = currentTenantId();
    if (fromAls && isUuid(fromAls)) return fromAls;
    const fallback = getProductionFallbackTenantId();
    if (fallback) return fallback;
    throw new ForbiddenException('tenant context required');
  }

  runWithTenant<T>(store: TenantStore, fn: () => T): T {
    return tenantAls.run(store, fn);
  }
}
