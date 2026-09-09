import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

function invoke(exception: unknown) {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({
        method: 'GET',
        url: '/api/v1/preauth/queue',
        headers: {},
        correlationId: 'trace-1',
      }),
    }),
  };

  new HttpExceptionFilter().catch(exception, host as never);
  return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
}

/**
 * §3.11 is explicit that the envelope is uniform and that clients "branch on
 * this [code], never on message". The previous filter collapsed 404, 409, 422
 * and 428 onto one `REQUEST_FAILED`, so `code` carried no information at exactly
 * the moments a client needs to choose between re-reading, retrying and giving up.
 */
describe('HttpExceptionFilter — API Spec §3.11 / §3.13', () => {
  it('emits only the specification envelope', () => {
    const { body } = invoke(new NotFoundException('no such order'));

    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error).toEqual(
      expect.objectContaining({
        code: 'NOT_FOUND',
        message: 'no such order',
        correlationId: 'trace-1',
      }),
    );
  });

  it('maps statuses onto distinct §3.13 codes', () => {
    expect(invoke(new NotFoundException()).body.error.code).toBe('NOT_FOUND');
    expect(invoke(new ForbiddenException()).body.error.code).toBe('INSUFFICIENT_SCOPE');
    expect(invoke(new ConflictException()).body.error.code).toBe('VERSION_CONFLICT');
    expect(invoke(new UnprocessableEntityException()).body.error.code).toBe(
      'DOMAIN_RULE_VIOLATION',
    );
    expect(
      invoke(new HttpException('x', HttpStatus.PRECONDITION_REQUIRED)).body.error.code,
    ).toBe('PRECONDITION_REQUIRED');
    expect(
      invoke(new HttpException('x', HttpStatus.SERVICE_UNAVAILABLE)).body.error.code,
    ).toBe('DEPENDENCY_UNAVAILABLE');
  });

  it('preserves a code the thrower supplied', () => {
    /*
      A domain thrower knows more than the filter: VERSION_CONFLICT carries the
      current version, INSUFFICIENT_SCOPE the scope. Re-deriving from the status
      would discard that.
    */
    const { body } = invoke(
      new ConflictException({
        code: 'IDEMPOTENCY_IN_PROGRESS',
        message: 'still running',
        currentVersion: 4,
      }),
    );

    expect(body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    expect(body.error.currentVersion).toBe(4);
    expect(body.error.correlationId).toBe('trace-1');
  });

  it('does not echo a 5xx message', () => {
    /*
      §9.4 classes API error bodies as PHI-prohibited. An unexpected fault's
      message can carry a query fragment or a row value, so the correlation id is
      the whole answer and the detail stays in the log.
    */
    const { status, body } = invoke(new Error('column patient_emirates_id = 784...'));

    expect(status).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toContain('784');
  });

  it('joins ValidationPipe messages rather than dropping them', () => {
    const { body } = invoke(
      new HttpException(
        { message: ['documentId must be a UUID', 'satisfiesRequirement should not be empty'] },
        HttpStatus.BAD_REQUEST,
      ),
    );

    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.message).toContain('documentId must be a UUID');
    expect(body.error.message).toContain('satisfiesRequirement');
  });

  it('echoes only a deliberately-built details array', () => {
    const withDetails = invoke(
      new HttpException(
        {
          code: 'VALIDATION_FAILED',
          message: 'bad',
          details: [{ field: 'limit', issue: 'above_maximum' }],
        },
        HttpStatus.BAD_REQUEST,
      ),
    );
    expect(withDetails.body.error.details).toEqual([
      { field: 'limit', issue: 'above_maximum' },
    ]);

    expect(invoke(new NotFoundException()).body.error.details).toEqual([]);
  });
});
