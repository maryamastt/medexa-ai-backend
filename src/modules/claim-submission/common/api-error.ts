import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';

/** API Spec §3.11 error envelope for Group H endpoints. */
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
