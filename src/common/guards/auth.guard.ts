import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccountsService } from '../../modules/accounts/accounts.service';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { DEV_TENANT_UUID, isPublicApiPath, isUuid } from '../tenancy/tenant-context';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      url?: string;
      headers: Record<string, string | string[] | undefined>;
      user?: unknown;
    }>();

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic || isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const headerSub = request.headers['x-user-sub'];
    const cognitoSub = Array.isArray(headerSub) ? headerSub[0] : headerSub;
    const authRequired = process.env.AUTH_REQUIRED === 'true';

    if (!cognitoSub || !String(cognitoSub).trim()) {
      if (authRequired) {
        throw new UnauthorizedException('Missing user identity');
      }
      request.user = this.devUser(request.headers);
      return true;
    }

    const user = await this.accountsService.findByCognitoSub(String(cognitoSub).trim());
    if (!user) {
      if (authRequired) {
        throw new UnauthorizedException('User not found');
      }
      // Local FE→Nest recon proxy: accept x-user-sub without accounts row.
      request.user = this.devUser(request.headers, String(cognitoSub).trim());
      return true;
    }

    request.user = user;
    return true;
  }

  private headerValue(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | undefined {
    const raw = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(raw) ? raw[0] : raw;
  }

  private devUser(
    headers: Record<string, string | string[] | undefined>,
    cognitoSub = 'local:dev',
  ) {
    const raw =
      this.headerValue(headers, 'x-tenant-id')?.trim() ||
      process.env.DEFAULT_TENANT_ID ||
      '';
    // Soft-auth must yield a UUID so recon canPersist (P0 Aurora) works locally.
    const tenantId = raw && isUuid(raw) ? raw : DEV_TENANT_UUID;
    return {
      id: 'dev-user',
      email: 'recon.dev@medexa.local',
      firstName: 'Recon',
      lastName: 'Dev',
      cognitoSub,
      tenant: { id: tenantId, name: 'Dev Tenant', slug: 'dev' },
      role: { id: 'dev-role', name: 'reviewer' },
      permissions: ['*'],
    };
  }
}
