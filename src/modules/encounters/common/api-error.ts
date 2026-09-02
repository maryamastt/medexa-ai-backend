import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';

/** Shared API Spec §3.11 error envelope (encounters / documents). */
export function apiError(
  code: string,
  message: string,
  status: HttpStatus,
  details?: Array<Record<string, unknown>>,
): HttpException {
  const body: Record<string, unknown> = {
    error: {
      code,
      message,
      correlationId: randomUUID(),
    },
  };
  if (details?.length) {
    (body.error as Record<string, unknown>).details = details;
  }
  return new HttpException(body, status);
}

export function notFoundError(message: string): HttpException {
  return apiError('NOT_FOUND', message, HttpStatus.NOT_FOUND);
}

export function validationFailed(message: string, details?: Array<Record<string, unknown>>): HttpException {
  return apiError('VALIDATION_FAILED', message, HttpStatus.UNPROCESSABLE_ENTITY, details);
}

export function domainRuleViolation(
  message: string,
  details?: Array<Record<string, unknown>>,
): HttpException {
  return apiError('DOMAIN_RULE_VIOLATION', message, HttpStatus.UNPROCESSABLE_ENTITY, details);
}

export function terminologyUnmapped(
  type: string,
  code: string,
  field: string,
): HttpException {
  return apiError(
    'TERMINOLOGY_UNMAPPED',
    `${type} identifier '${code}' is not mapped to an active canonical reference.`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    [{ field, path: field, issue: 'UNMAPPED', terminologyType: type, originalCode: code }],
  );
}

export function invalidState(message: string): HttpException {
  return apiError('INVALID_STATE_TRANSITION', message, HttpStatus.UNPROCESSABLE_ENTITY);
}

export function preconditionFailed(message: string): HttpException {
  return apiError('PRECONDITION_FAILED', message, HttpStatus.PRECONDITION_FAILED);
}

export function idempotencyConflict(message: string): HttpException {
  return apiError('IDEMPOTENCY_KEY_CONFLICT', message, HttpStatus.CONFLICT);
}

export function missingTenant(): HttpException {
  return apiError('VALIDATION_FAILED', 'x-tenant-id header is required.', HttpStatus.BAD_REQUEST);
}
