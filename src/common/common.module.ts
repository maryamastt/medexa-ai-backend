import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { RequestIdInterceptor } from './interceptors/request-id.interceptor';
import { TenancyService } from './tenancy/tenancy.service';
import { TenantContextMiddleware } from './tenancy/tenant-context.middleware';

@Module({
  providers: [
    TenancyService,
    TenantContextMiddleware,
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
  ],
  exports: [TenancyService, TenantContextMiddleware],
})
export class CommonModule {}
