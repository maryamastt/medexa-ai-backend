import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  ConflictException,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { createHash } from 'crypto';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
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

    return next.handle().pipe(
      tap({
        next: async (data) => {
          const res = context.switchToHttp().getResponse();
          await this.prisma.db.idempotencyRecord.updateMany({
            where: {
              tenantId,
              key: idempotencyKey,
            },
            data: {
              state: 'Completed',
              responseStatus: res.statusCode,
              responseBody: data ? (data as any) : {},
            },
          });
        },
        error: async () => {
          await this.prisma.db.idempotencyRecord.deleteMany({
            where: {
              tenantId,
              key: idempotencyKey,
              state: 'InProgress',
            },
          });
        },
      }),
    );
  }
}
