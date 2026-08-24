import { HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';

const CODE_PRIORITY = [
  'QUERY_OPEN',
  'INVALID_STATE_TRANSITION',
  'VALIDATION_FAILED',
  'DOMAIN_RULE_VIOLATION',
] as const;

export type AssemblyBlockerCode = (typeof CODE_PRIORITY)[number];

export class ClaimAssemblyBlockedException extends HttpException {
  readonly blockers: string[];

  constructor(blockers: string[]) {
    const code = ClaimAssemblyBlockedException.resolveErrorCode(blockers);
    super(
      {
        error: {
          code,
          message: `Claim assembly blocked: ${blockers.join('; ')}`,
          correlationId: randomUUID(),
          details: blockers.map((issue) => ({ issue })),
        },
      },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
    this.blockers = [...blockers];
  }

  static resolveErrorCode(blockers: string[]): AssemblyBlockerCode {
    for (const code of CODE_PRIORITY) {
      if (blockers.some((b) => b.startsWith(`${code}:`))) {
        return code;
      }
    }
    return 'DOMAIN_RULE_VIOLATION';
  }
}
