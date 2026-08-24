import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { TenancyService } from './tenancy.service';
import { tenantContextStorage } from './tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

/**
 * Sets app.currentTenant for the request (AsyncLocalStorage + optional Postgres GUC).
 * Mirrors Django TenantContextMiddleware / set_tenant_context.
 */
@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(
    private readonly tenancy: TenancyService,
    private readonly prisma: PrismaService,
  ) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const tenantId = this.tenancy.resolveTenantId(
      req.headers as Record<string, string | string[] | undefined>,
    );

    tenantContextStorage.run({ tenantId }, () => {
      void this.applyDbGuc(tenantId);
      next();
    });
  }

  private async applyDbGuc(tenantId: string | null): Promise<void> {
    if (!this.prisma.enabled) return;
    try {
      if (tenantId) {
        await this.prisma.$executeRawUnsafe(
          `SELECT set_config('app.current_tenant', $1, true)`,
          tenantId,
        );
      } else {
        await this.prisma.$executeRawUnsafe(
          `SELECT set_config('app.current_tenant', '', true)`,
        );
      }
    } catch {
      // Local / non-RLS DBs may not accept GUCs — ALS still holds tenant.
    }
  }
}
