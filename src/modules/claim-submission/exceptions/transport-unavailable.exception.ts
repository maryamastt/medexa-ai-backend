import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';

/** Mock EDCH/DHPO channel failure — API Spec §5.7 `503 DEPENDENCY_UNAVAILABLE`. */
export class TransportUnavailableException extends HttpException {
  constructor(message = 'EDCH/DHPO channel is unavailable.') {
    super(
      {
        error: {
          code: 'DEPENDENCY_UNAVAILABLE',
          message,
          correlationId: randomUUID(),
        },
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
