import { describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '@nestjs/common';
import { OpsAuthGuard } from './ops-auth.guard';

function context(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization } }),
      getResponse: () => ({ setHeader: jest.fn() }),
    }),
  } as unknown as ExecutionContext;
}

describe('OpsAuthGuard', () => {
  const config = {
    get: (key: string) =>
      key === 'OPS_ADMIN_USERNAME' ? 'admin' : 'strong-secret',
  } as ConfigService;
  const guard = new OpsAuthGuard(config);

  it('accepts matching Basic credentials', () => {
    const value = Buffer.from('admin:strong-secret').toString('base64');
    expect(guard.canActivate(context(`Basic ${value}`))).toBe(true);
  });

  it('rejects missing Authorization header', () => {
    expect(() => guard.canActivate(context(undefined))).toThrow(
      'Operations credentials required',
    );
  });

  it('rejects invalid credentials', () => {
    const value = Buffer.from('admin:wrong').toString('base64');
    expect(() => guard.canActivate(context(`Basic ${value}`))).toThrow(
      'Operations credentials required',
    );
  });
});
