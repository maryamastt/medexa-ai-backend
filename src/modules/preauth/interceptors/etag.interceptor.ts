import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { Observable, map } from 'rxjs';
import { formatETag } from '../domain/concurrency';

/**
 * Emit the `ETag` response header from a payload's row version — API Spec §3.3.
 *
 * ── The defect this closes ─────────────────────────────────────────────────
 * The optimistic-concurrency contract was built from both ends and never joined
 * in the middle. `domain/concurrency.ts` parses `If-Match` correctly and the
 * writes are compare-and-swapped on `version`, so a lost update is impossible.
 * But the validator was only ever returned *inside the body of a write
 * response*, and the read endpoints did not return it at all — `mapDetailResponse`
 * omitted `version` entirely.
 *
 * §3.7 describes one cycle: *"Single-resource reads return an ETag… Updates
 * should send `If-Match: <etag>`… the client re-reads, re-applies, and retries."*
 * With no ETag on the read, a client that follows that cycle literally has
 * nothing to put in the header, and a client recovering from a 409 has no way to
 * obtain the new validator except by performing another write. The mechanism was
 * unusable by a conforming client — which is worse than absent, because it looks
 * present.
 *
 * ── Why an interceptor rather than `res.setHeader` per handler ─────────────
 * The same reasoning as `IdempotencyInterceptor`: a cross-cutting response
 * property that each handler must remember to set is one a handler will
 * eventually forget, and the omission is silent — no error, no failing test,
 * just a client that cannot do optimistic concurrency on that one route. Making
 * it structural means a new endpoint returning a versioned resource is
 * conformant by default rather than by diligence.
 *
 * ── Why it reads the body rather than re-querying ──────────────────────────
 * The version travelling in the response body is, by construction, the version
 * of the row that response was built from. Re-reading the row here would open a
 * window in which the header describes a *newer* representation than the body —
 * an ETag that does not match the bytes it is attached to, which is precisely
 * the failure it exists to prevent.
 */
@Injectable()
export class ETagInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const response = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      map((body: unknown) => {
        const version = extractVersion(body);
        if (version != null) {
          response.setHeader('ETag', formatETag(version));
          /*
            §3.3: PHI-bearing responses are never cached. An authorization
            request carries clinical context, and a cached copy would also
            defeat the read-then-If-Match cycle by serving a stale validator.
          */
          response.setHeader('Cache-Control', 'no-store');
        }
        return body;
      }),
    );
  }
}

/**
 * Find the row version in a response payload.
 *
 * Accepts `version` at the top level or nested one level under `audit`, because
 * §4.8 places it on the `AuditStamp` while several of this module's payloads
 * carry it flat. Deliberately does not search deeper: a `version` found at an
 * arbitrary depth might belong to a rule, a ruleset or a prompt template rather
 * than to the resource being returned, and an ETag derived from the wrong
 * entity's version is a concurrency check that silently never fires.
 */
function extractVersion(body: unknown): number | null {
  if (typeof body !== 'object' || body === null) return null;

  const top = (body as { version?: unknown }).version;
  if (Number.isInteger(top)) return top as number;

  const audit = (body as { audit?: unknown }).audit;
  if (typeof audit === 'object' && audit !== null) {
    const nested = (audit as { version?: unknown }).version;
    if (Number.isInteger(nested)) return nested as number;
  }

  return null;
}
