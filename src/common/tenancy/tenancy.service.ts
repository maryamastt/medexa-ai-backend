import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Multi-tenancy helper. Aurora RLS will enforce tenant_id at DB layer.
 * Controllers should resolve tenant from Cognito claims or header (local only).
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
}
