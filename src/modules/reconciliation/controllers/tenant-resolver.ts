import { currentTenantId, isUuid } from '../../../common/tenancy/tenant-context';
import { TenancyService } from '../../../common/tenancy/tenancy.service';

export function resolveTenant(tenancy: TenancyService, header?: string): string {
  const fromAls = currentTenantId();
  if (fromAls && isUuid(fromAls)) return fromAls;
  return tenancy.resolveForRequest({ headerTenant: header?.trim() || null });
}
