import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isPublicApiPath, tenantAls } from './tenant-context';
import { TenancyService } from './tenancy.service';

/**
 * Sets app.currentTenant for the request (AsyncLocalStorage + optional Postgres GUC).
 * Mirrors Django TenantContextMiddleware / set_tenant_context.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(private readonly tenancy: TenancyService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    if (isPublicApiPath(req.originalUrl || req.url)) {
      next();
      return;
    }

    const headerTenant = this.tenancy.resolveTenantId(
      req.headers as Record<string, string | string[] | undefined>,
    );
    const tenantId = this.tenancy.resolveForRequest({ headerTenant });
    tenantAls.run({ tenantId }, next);
  }

}
