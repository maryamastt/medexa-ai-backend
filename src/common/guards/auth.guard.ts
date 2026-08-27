import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccountsService } from '../../modules/accounts/accounts.service';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { isPublicApiPath, isUuid } from '../tenancy/tenant-context';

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
    if (!cognitoSub || !String(cognitoSub).trim()) {
      throw new UnauthorizedException('Missing user identity');
    }

    const user = await this.accountsService.findByCognitoSub(
      String(cognitoSub).trim(),
    );
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const headerTenantRaw = request.headers['x-tenant-id'];
    const headerTenant = Array.isArray(headerTenantRaw)
      ? headerTenantRaw[0]
      : headerTenantRaw;
    if (
      headerTenant &&
      isUuid(headerTenant) &&
      user.tenant.id !== headerTenant.trim()
    ) {
      throw new UnauthorizedException('User not found');
    }

    request.user = user;
    return true;
  }
}
