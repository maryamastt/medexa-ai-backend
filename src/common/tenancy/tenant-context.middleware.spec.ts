import { describe, expect, it, jest } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import { TenantContextMiddleware } from './tenant-context.middleware';
import type { TenancyService } from './tenancy.service';

describe('TenantContextMiddleware', () => {
  it('does not require tenant context for public health paths', () => {
    const tenancy = {
      resolveTenantId: jest.fn(),
      resolveForRequest: jest.fn(() => {
        throw new Error('tenant context required');
      }),
    } as unknown as TenancyService;
    const middleware = new TenantContextMiddleware(tenancy);
    const next = jest.fn() as unknown as NextFunction;

    middleware.use(
      {
        originalUrl: '/api/v1/health/ready',
        headers: {},
      } as Request,
      {} as Response,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(tenancy.resolveForRequest).not.toHaveBeenCalled();
  });
});
