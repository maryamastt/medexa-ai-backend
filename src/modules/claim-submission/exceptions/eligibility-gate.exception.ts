import { HttpException, HttpStatus } from '@nestjs/common';
import { EligibilityOutcome } from '@prisma/client';

export class EligibilityGateException extends HttpException {
  constructor(currentState: EligibilityOutcome, payerStatedReason?: string) {
    super(
      {
        error: {
          code: 'ELIGIBILITY_NOT_VERIFIED',
          message: 'Visit eligibility must be verified before claim submission.',
          currentState,
          payerStatedReason: payerStatedReason ?? null,
        },
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}
