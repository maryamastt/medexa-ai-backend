import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  currentTenantId,
  DEV_TENANT_UUID,
  isUuid,
  tenantAls,
  type TenantStore,
} from './tenant-context';

/**
 * Multi-tenancy helper. Aurora RLS enforces tenant_id at DB layer via app.tenant_id GUC.
 * Local: x-tenant-id header (mapped to DEV_TENANT_UUID when non-UUID in development).
 * When COGNITO_ISSUER is set: prefer JWT tenant_id claim.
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
   * Prefer JWT claim when Cognito is configured; else header; else dev default.
   */
  resolveForRequest(opts: {
    headerTenant?: string | null;
    jwtTenant?: string | null;
  }): string {
    const issuer = this.config.get<string>('cognito.issuer');
    const isDev = this.config.get<string>('nodeEnv') !== 'production';

    const candidates = issuer
      ? [opts.jwtTenant, opts.headerTenant]
      : [opts.headerTenant, opts.jwtTenant];

    for (const c of candidates) {
      if (!c) continue;
      if (isUuid(c)) return c;
      if (isDev) return DEV_TENANT_UUID;
      throw new ForbiddenException('tenant_id must be a UUID');
    }

    if (isDev) return DEV_TENANT_UUID;
    throw new ForbiddenException('tenant context required');
  }

  requireTenantId(): string {
    const fromAls = currentTenantId();
    if (fromAls) return fromAls;
    const isDev = this.config.get<string>('nodeEnv') !== 'production';
    if (isDev) return DEV_TENANT_UUID;
    throw new ForbiddenException('tenant context required');
  }

  runWithTenant<T>(store: TenantStore, fn: () => T): T {
    return tenantAls.run(store, fn);
  }
}
