import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';

@Injectable()
export class OpsAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: { authorization?: string };
    }>();
    const response = context.switchToHttp().getResponse<{
      setHeader(name: string, value: string): void;
    }>();
    const expectedUser = this.config.get<string>('OPS_ADMIN_USERNAME');
    const expectedPassword = this.config.get<string>('OPS_ADMIN_PASSWORD');
    const credentials = parseBasicAuth(request.headers.authorization);

    if (
      !expectedUser ||
      !expectedPassword ||
      !credentials ||
      !safeEqual(credentials.username, expectedUser) ||
      !safeEqual(credentials.password, expectedPassword)
    ) {
      response.setHeader('WWW-Authenticate', 'Basic realm="Medexa Operations"');
      throw new UnauthorizedException('Operations credentials required');
    }
    return true;
  }
}

function parseBasicAuth(
  authorization: string | undefined,
): { username: string; password: string } | null {
  if (!authorization?.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString(
      'utf8',
    );
    const separator = decoded.indexOf(':');
    if (separator < 0) return null;
    return {
      username: decoded.slice(0, separator),
      password: decoded.slice(separator + 1),
    };
  } catch {
    return null;
  }
}

function safeEqual(actual: string, expected: string): boolean {
  const actualHash = createHash('sha256').update(actual).digest();
  const expectedHash = createHash('sha256').update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}
