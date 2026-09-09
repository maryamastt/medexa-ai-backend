import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { createHash } from 'crypto';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(private readonly prisma: PrismaService) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest();
    const idempotencyKey = request.headers['idempotency-key'];

    if (!idempotencyKey) {
      return next.handle();
    }

    // Usually principal is in request.user or request.principal depending on AuthGuard
    const tenantId =
      request.principal?.tenantId ??
      (request.user as { tenant?: { id: string } } | undefined)?.tenant?.id;
    if (!tenantId) {
      return next.handle();
    }

    const endpoint = `${request.method} ${request.url}`;
    const payloadString = JSON.stringify(request.body || {});
    const fingerprint = createHash('sha256').update(payloadString).digest('hex');

    // 1. Try to fetch the existing record
    let record = await this.prisma.db.idempotencyRecord.findFirst({
      where: {
        tenantId,
        key: idempotencyKey,
      },
    });

    if (record) {
      // If it exists, verify fingerprint and endpoint
      if (record.fingerprint !== fingerprint || record.endpoint !== endpoint) {
        throw new ConflictException(
          'Idempotency key used with different payload or endpoint',
        );
      }

      if (record.state === 'Completed' && record.responseStatus) {
        // Return cached response
        context.switchToHttp().getResponse().status(record.responseStatus);
        return of(record.responseBody);
      } else if (record.state === 'InProgress') {
        throw new ConflictException(
          'A request with this idempotency key is already in progress',
        );
      }
    } else {
      // 2. Create the record if it doesn't exist
      try {
        record = await this.prisma.db.idempotencyRecord.create({
          data: {
            tenantId,
            key: idempotencyKey,
            endpoint,
            fingerprint,
            state: 'InProgress',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
          },
        });
      } catch (err: any) {
        // Handle race condition if created simultaneously
        if (err.code === 'P2002') {
          throw new ConflictException(
            'A request with this idempotency key is already in progress',
          );
        }
        throw err;
      }
    }

    /*
      Settle the record after the handler resolves.

      Two things here are deliberate, and the interceptor crashed the process
      without either of them.

      `prisma.raw`, not `prisma.db`. The tenant-scoped accessor returns the
      request's ALS transaction, and that transaction has already committed by
      the time this callback runs — the bookkeeping is *post*-response. Prisma
      answers a query on a committed transaction with P2028, so every request
      carrying an Idempotency-Key failed here. Dropping to the raw client is
      safe for this table specifically: it carries no RLS policy, and both
      statements already filter on `tenantId` explicitly rather than relying on
      the session GUC to scope them.

      And the callbacks swallow their own failures. `tap` does not await an
      async callback, so a rejection inside one becomes an unhandled rejection
      and takes the process down — a failure to *record* that a request
      succeeded was killing the server that had just served it. Bookkeeping is
      not worth the process; a lost record costs a duplicate-work window, which
      is the lesser failure by a wide margin.
    */
    const settle = async (fn: () => Promise<unknown>): Promise<void> => {
      try {
        await fn();
      } catch (err) {
        this.logger.warn(
          `Idempotency bookkeeping failed for key ${idempotencyKey}: ` +
            `${(err as Error).message}`,
        );
      }
    };

    return next.handle().pipe(
      tap({
        next: (data) => {
          const res = context.switchToHttp().getResponse();
          void settle(() =>
            this.prisma.raw.idempotencyRecord.updateMany({
              where: { tenantId, key: idempotencyKey },
              data: {
                state: 'Completed',
                responseStatus: res.statusCode,
                responseBody: data ? (data as any) : {},
              },
            }),
          );
        },
        error: () => {
          void settle(() =>
            this.prisma.raw.idempotencyRecord.deleteMany({
              where: { tenantId, key: idempotencyKey, state: 'InProgress' },
            }),
          );
        },
      }),
    );
  }
}
