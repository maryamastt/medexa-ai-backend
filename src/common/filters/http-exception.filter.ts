import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * The single error envelope — API Specification §3.11 and §3.13.
 *
 * ── What §3.11 requires, and what this used to emit ────────────────────────
 * §3.11: *"Every error response — from any endpoint, at any status — uses the
 * same envelope. Error responses are never bespoke per operation."* The shape is
 * `{ error: { code, message, details, correlationId, documentationUrl } }` and
 * nothing else.
 *
 * This filter emitted that object *plus* four top-level fields (`statusCode`,
 * `path`, `timestamp`, `message`) and put the trace id outside `error` as
 * `requestId`. More consequentially it collapsed the whole §3.13 catalogue into
 * four codes, so **404, 409, 422 and 428 all arrived as `REQUEST_FAILED`** —
 * while §3.11 instructs clients to *"branch on this, never on message"*. A
 * conforming client could not distinguish "no such order" from "another reviewer
 * decided first" from "you must send If-Match", which are three different things
 * for it to do next. The contract said branch on `code`; the platform made `code`
 * carry no information.
 *
 * ── Why this is safe to change ─────────────────────────────────────────────
 * Nothing in the repository asserts on the old shape. The frontend already
 * prefers the specification envelope — `lib/api/client.ts`, `readApiError`,
 * reads `error.code` / `error.message` first and only then falls back to the
 * legacy top-level fields — so tightening to §3.11 gives it a `code` worth
 * branching on for the first time, rather than taking anything away.
 *
 * ── No PHI in errors ───────────────────────────────────────────────────────
 * §3.11: *"`details.value` echoes only non-sensitive values — a rejected
 * procedure code, yes; an Emirates ID or member number, never."* `details` is
 * therefore only ever populated from a structured `details` array a thrower
 * built deliberately. Validation messages are passed through as `message`, never
 * exploded into per-field values here, because this filter cannot tell which
 * field held an identifier — the thrower can, and it is the thrower's job.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const body =
      exception instanceof HttpException ? exception.getResponse() : null;

    const correlationId =
      (request as Request & { correlationId?: string }).correlationId ??
      (request as Request & { requestId?: string }).requestId ??
      (request.headers['x-correlation-id'] as string | undefined);

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    /*
      A thrower that already built a §3.11 `error` object knows more than this
      filter does — `VERSION_CONFLICT` carries `currentVersion`,
      `INSUFFICIENT_SCOPE` carries the scope. It is passed through with only the
      correlation id filled in, so a domain-specific code is never overwritten
      by this filter's status-derived guess.
    */
    const nested = asRecord(body)?.error;
    if (isRecord(nested)) {
      response.status(status).json({
        error: { correlationId, ...nested },
      });
      return;
    }

    /*
      A thrower that passed a bare `{ code, message, ... }` — the shape used by
      `ConflictException({ code: 'VERSION_CONFLICT', ... })` throughout pre-auth
      — is wrapped rather than re-derived, for the same reason.
    */
    const flat = asRecord(body);
    if (flat && typeof flat.code === 'string') {
      const { code, message, ...rest } = flat;
      response.status(status).json({
        error: {
          code,
          message: typeof message === 'string' ? message : defaultMessage(status),
          correlationId,
          ...rest,
        },
      });
      return;
    }

    response.status(status).json({
      error: {
        code: codeForStatus(status, exception),
        message: messageOf(body, exception, status),
        details: detailsOf(body),
        correlationId,
      },
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/**
 * Map an HTTP status onto the §3.13 catalogue.
 *
 * This is the fallback for exceptions thrown without a code — chiefly Nest's own
 * `NotFoundException`, `ConflictException` and friends raised with a plain
 * string. It is a coarser answer than a thrower-supplied code and deliberately
 * so: the status is genuinely all that is known here. What it must not do is
 * flatten distinct statuses onto one code, which is what made the previous
 * version's `code` field useless.
 *
 * 409 resolves to `VERSION_CONFLICT` rather than `DUPLICATE_RESOURCE`: in this
 * codebase every uncoded 409 originates from a compare-and-swap losing a race
 * (`isCasLoss`), and duplicate-key conflicts are thrown with an explicit code.
 * The commoner cause is the safer default when the client's next action differs
 * — re-read and retry, versus do not retry.
 */
function codeForStatus(status: number, exception: unknown): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'VALIDATION_FAILED';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHENTICATED';
    case HttpStatus.FORBIDDEN:
      return 'INSUFFICIENT_SCOPE';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'VERSION_CONFLICT';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'PAYLOAD_TOO_LARGE';
    case HttpStatus.UNSUPPORTED_MEDIA_TYPE:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return 'DOMAIN_RULE_VIOLATION';
    case HttpStatus.PRECONDITION_REQUIRED:
      return 'PRECONDITION_REQUIRED';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    case HttpStatus.SERVICE_UNAVAILABLE:
      return 'DEPENDENCY_UNAVAILABLE';
    case HttpStatus.GATEWAY_TIMEOUT:
      return 'DEPENDENCY_TIMEOUT';
    default:
      return status >= 500
        ? 'INTERNAL_ERROR'
        : exception instanceof HttpException
          ? 'VALIDATION_FAILED'
          : 'INTERNAL_ERROR';
  }
}

function defaultMessage(status: number): string {
  return status >= 500 ? 'Internal server error' : 'Request failed';
}

function messageOf(body: unknown, exception: unknown, status: number): string {
  if (typeof body === 'string') return body;

  const record = asRecord(body);
  const raw = record?.message;
  if (typeof raw === 'string') return raw;
  /*
    `ValidationPipe` reports an array of messages. They are joined rather than
    dropped: a caller reading `message` for a 400 needs to know which field, and
    the structural detail is already free of values (class-validator reports
    constraint text, not the rejected input).
  */
  if (Array.isArray(raw)) return raw.filter((m) => typeof m === 'string').join('; ');

  /*
    A 5xx message is not echoed. An unexpected fault's message can carry a query
    fragment, a driver error or a row value — §9.4 classes API error bodies as
    PHI-prohibited, so the correlation id is the whole answer and the detail
    stays in the log.
  */
  if (status >= 500) return defaultMessage(status);

  return exception instanceof Error && exception.message
    ? exception.message
    : defaultMessage(status);
}

/** Only a deliberately-built `details` array is echoed — see the PHI note above. */
function detailsOf(body: unknown): unknown[] {
  const details = asRecord(body)?.details;
  return Array.isArray(details) ? details : [];
}
