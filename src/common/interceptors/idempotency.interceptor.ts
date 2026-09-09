import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  ConflictException,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { createHash } from 'crypto';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { currentTenantId, DEV_TENANT_UUID } from '../tenancy/tenant-context';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy?: TenancyService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest();
    let idempotencyKey: string | undefined = request.headers['idempotency-key'];

    // Resolve tenantId cleanly across AuthGuard, TenancyService, ALS, and Dev fallback
    const tenantId =
      request.principal?.tenantId ??
      (request.user as { tenant?: { id: string } } | undefined)?.tenant?.id ??
      (this.tenancy ? this.tenancy.resolveTenantId(request.headers) : null) ??
      currentTenantId() ??
      DEV_TENANT_UUID;

    if (!tenantId) {
      return next.handle();
    }

    // If client did not provide Idempotency-Key header, provide deterministic fallback for appeal submissions
    if (!idempotencyKey && request.params?.id && request.url.includes('/submit-appeal')) {
      idempotencyKey = `appeal-submit:${tenantId}:${request.params.id}`;
    }

    if (!idempotencyKey) {
      return next.handle();
    }

    const endpoint = `${request.method} ${request.url}`;
    const payloadString = JSON.stringify(request.body || {});
    const fingerprint = createHash('sha256').update(payloadString).digest('hex');

    // 1. Try to fetch existing idempotency record
    const record = await this.prisma.db.idempotencyRecord.findFirst({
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
        // Return cached response without re-executing EDI dispatch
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
        await this.prisma.db.idempotencyRecord.create({
          data: {
            tenantId,
            key: idempotencyKey,
            endpoint,
            fingerprint,
            state: 'InProgress',
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours TTL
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
              responseStatus: res.statusCode || 200,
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
