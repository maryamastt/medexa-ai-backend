import { HttpException } from '@nestjs/common';

export class EligibilityError extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status = 422,
    public readonly details: unknown[] = [],
  ) {
    super({ error: { code, message, details } }, status);
  }
}
