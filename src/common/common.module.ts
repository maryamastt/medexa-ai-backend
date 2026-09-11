import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from '../infrastructure/prisma/prisma.module';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { RequestIdInterceptor } from './interceptors/request-id.interceptor';
import { TenantContextInterceptor } from './interceptors/tenant.interceptor';
import { EligibilityQaIngressMiddleware } from './tenancy/eligibility-qa-ingress.middleware';
import { TenancyService } from './tenancy/tenancy.service';
import { TenantContextMiddleware } from './tenancy/tenant-context.middleware';

import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';

@Module({
  imports: [PrismaModule],
  providers: [
    TenancyService,
    TenantContextMiddleware,
    EligibilityQaIngressMiddleware,
    IdempotencyInterceptor,
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
  exports: [
    TenancyService,
    TenantContextMiddleware,
    EligibilityQaIngressMiddleware,
    IdempotencyInterceptor,
  ],
})
export class CommonModule {}
