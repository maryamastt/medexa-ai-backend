import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import {
  TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
  TEMPORARY_ELIGIBILITY_QA_INGRESS_REQUIRED,
  TEMPORARY_ELIGIBILITY_QA_TENANT_ID,
  TEMPORARY_ELIGIBILITY_QA_USER_SUB,
} from './eligibility-qa-ingress-credentials';
import {
  ELIGIBILITY_QA_INGRESS_HEADER,
  isEligibilityQaIngressPath,
  safeEqualText,
} from './eligibility-qa-ingress';
import { isUuid } from './tenant-context';

/**
 * Eligibility QA ingress gate.
 *
 * Local development only (NODE_ENV=development and not running on ECS):
 * - Middleware is a no-op so local-qa x-user-sub continues to work.
 *
 * Non-development / AWS:
 * - Eligibility Check-In paths require x-medexa-eligibility-qa-key
 * - Uses temporary backend constants (not ECS Secrets Manager JSON keys)
 * - Missing/invalid key => UnauthorizedException (fail closed)
 * - Client x-user-sub / x-tenant-id are ignored; forced to QA constants
 * - Must run before TenantContextMiddleware (see AppModule.configure)
 * - Routes remain AuthGuard-protected (not @Public)
 */
@Injectable()
export class EligibilityQaIngressMiddleware implements NestMiddleware {
  constructor(private readonly config: ConfigService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const nodeEnv = (
      this.config.get<string>('NODE_ENV') ??
      process.env.NODE_ENV ??
      ''
    )
      .trim()
      .toLowerCase();
    const runningOnEcs = Boolean(
      process.env.AWS_EXECUTION_ENV ||
        process.env.ECS_CONTAINER_METADATA_URI ||
        process.env.ECS_CONTAINER_METADATA_URI_V4,
    );
    const isLocalDevelopment = nodeEnv === 'development' && !runningOnEcs;

    // Fail-open only for local development outside ECS.
    if (isLocalDevelopment) {
      next();
      return;
    }

    if (!TEMPORARY_ELIGIBILITY_QA_INGRESS_REQUIRED) {
      next();
      return;
    }

    const method = req.method ?? 'GET';
    const url = req.originalUrl || req.url || '/';
    if (!isEligibilityQaIngressPath(method, url)) {
      next();
      return;
    }

    const expectedKey = TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY;
    const provided = headerValue(req.headers[ELIGIBILITY_QA_INGRESS_HEADER]);
    if (!safeEqualText(provided, expectedKey)) {
      throw new UnauthorizedException(
        'Eligibility QA ingress credentials required',
      );
    }

    const qaSub = TEMPORARY_ELIGIBILITY_QA_USER_SUB?.trim() ?? '';
    const qaTenant = TEMPORARY_ELIGIBILITY_QA_TENANT_ID?.trim() ?? '';
    if (!qaSub || !isUuid(qaTenant)) {
      throw new UnauthorizedException(
        'Eligibility QA identity is not configured',
      );
    }

    // Force controlled identity + tenant — browser/client headers cannot choose them.
    req.headers['x-user-sub'] = qaSub;
    req.headers['x-tenant-id'] = qaTenant;
    next();
  }
}

function headerValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}
