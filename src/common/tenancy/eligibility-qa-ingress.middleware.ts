import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import {
  ELIGIBILITY_QA_INGRESS_HEADER,
  isEligibilityQaIngressPath,
  safeEqualText,
} from './eligibility-qa-ingress';

/**
 * Eligibility QA ingress gate.
 *
 * Local development only (NODE_ENV=development and
 * ELIGIBILITY_QA_INGRESS_REQUIRED is not explicitly true):
 * - Middleware is a no-op so local-qa x-user-sub continues to work.
 *
 * Non-development / AWS (including when the REQUIRED flag is unset):
 * - Eligibility Check-In paths require x-medexa-eligibility-qa-key
 * - Missing/invalid key => UnauthorizedException (fail closed)
 * - Client x-user-sub is ignored; identity is forced to ELIGIBILITY_QA_USER_SUB
 * - Routes remain AuthGuard-protected (not @Public)
 */
@Injectable()
export class EligibilityQaIngressMiddleware implements NestMiddleware {
  constructor(private readonly config: ConfigService) {}

  use(req: Request, _res: Response, next: NextFunction): void {
    const explicitRequired =
      (
        this.config.get<string>('ELIGIBILITY_QA_INGRESS_REQUIRED') ??
        process.env.ELIGIBILITY_QA_INGRESS_REQUIRED ??
        ''
      )
        .trim()
        .toLowerCase() === 'true';

    const nodeEnv = (
      this.config.get<string>('NODE_ENV') ??
      process.env.NODE_ENV ??
      ''
    )
      .trim()
      .toLowerCase();
    const isDevelopment = nodeEnv === 'development';

    // Fail-open only for local development when the flag is not forced on.
    if (isDevelopment && !explicitRequired) {
      next();
      return;
    }

    const method = req.method ?? 'GET';
    const url = req.originalUrl || req.url || '/';
    if (!isEligibilityQaIngressPath(method, url)) {
      next();
      return;
    }

    const expectedKey = (
      this.config.get<string>('ELIGIBILITY_QA_INGRESS_KEY') ??
      process.env.ELIGIBILITY_QA_INGRESS_KEY ??
      ''
    ).trim();
    if (!expectedKey) {
      throw new UnauthorizedException(
        'Eligibility QA ingress is not configured',
      );
    }

    const provided = headerValue(req.headers[ELIGIBILITY_QA_INGRESS_HEADER]);
    if (!safeEqualText(provided, expectedKey)) {
      throw new UnauthorizedException(
        'Eligibility QA ingress credentials required',
      );
    }

    const qaSub = (
      this.config.get<string>('ELIGIBILITY_QA_USER_SUB') ??
      process.env.ELIGIBILITY_QA_USER_SUB ??
      'eligibility-qa-reviewer'
    ).trim();
    if (!qaSub) {
      throw new UnauthorizedException(
        'Eligibility QA identity is not configured',
      );
    }

    // Force controlled identity — browser/client x-user-sub cannot choose the actor.
    req.headers['x-user-sub'] = qaSub;
    next();
  }
}

function headerValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}
