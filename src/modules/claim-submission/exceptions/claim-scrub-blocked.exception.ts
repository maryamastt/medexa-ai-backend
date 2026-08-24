import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ScrubResultDto } from '../dto/scrub-result.dto';

export class ClaimScrubBlockedException extends HttpException {
  readonly scrubResult: ScrubResultDto;

  constructor(scrubResult: ScrubResultDto) {
    super(
      {
        error: {
          code: 'SCRUB_BLOCKED',
          message: `Submission halted: ${scrubResult.blockers.length} BRVR blocker(s) must be resolved.`,
          correlationId: randomUUID(),
          details: scrubResult.blockers.map((blocker) => ({
            field: blocker.field,
            issue: blocker.ruleId,
            value: blocker.requiredFix,
          })),
        },
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
    this.scrubResult = scrubResult;
  }
}
