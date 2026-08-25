import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, from, lastValueFrom } from 'rxjs';
import { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { isPublicApiPath, isUuid } from '../tenancy/tenant-context';

type AuthedRequest = Request & {
  user?: { tenant_id?: string; 'custom:tenant_id'?: string; sub?: string };
};

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(
    private readonly tenancy: TenancyService,
    private readonly prisma: PrismaService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthedRequest>();

    if (isPublicApiPath(request.url ?? '/')) {
      return next.handle();
    }

    const headerTenant = this.tenancy.resolveTenantId(
      request.headers as Record<string, string | string[] | undefined>,
    );
    const jwtTenant =
      request.user?.tenant_id ?? request.user?.['custom:tenant_id'] ?? null;

    let tenantId: string;
    try {
      tenantId = this.tenancy.resolveForRequest({
        headerTenant,
        jwtTenant,
      });
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      throw new ForbiddenException('tenant context required');
    }

    const userHeader = request.headers['x-user-id'];
    const userId = Array.isArray(userHeader)
      ? userHeader[0]
      : typeof userHeader === 'string'
        ? userHeader
        : request.user?.sub;
    const roleHeader = request.headers['x-role'];
    const role = Array.isArray(roleHeader)
      ? roleHeader[0]
      : typeof roleHeader === 'string'
        ? roleHeader
        : undefined;

    return from(
      this.prisma.runWithTenant(
        {
          tenantId,
          userId: isUuid(userId) ? userId : undefined,
          role,
        },
        () => lastValueFrom(next.handle()),
      ),
    );
  }
}
