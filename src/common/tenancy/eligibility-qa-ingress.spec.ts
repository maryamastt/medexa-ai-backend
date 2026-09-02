import {
  ELIGIBILITY_QA_INGRESS_HEADER,
  isEligibilityQaIngressPath,
} from './eligibility-qa-ingress';
import {
  TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
  TEMPORARY_ELIGIBILITY_QA_TENANT_ID,
  TEMPORARY_ELIGIBILITY_QA_USER_SUB,
} from './eligibility-qa-ingress-credentials';
import { EligibilityQaIngressMiddleware } from './eligibility-qa-ingress.middleware';
import { TenantContextMiddleware } from './tenant-context.middleware';
import type { TenancyService } from './tenancy.service';

describe('Eligibility QA ingress path allowlist', () => {
  it('allows only Check-In / Eligibility routes', () => {
    expect(isEligibilityQaIngressPath('POST', '/api/v1/patients/lookup')).toBe(
      true,
    );
    expect(isEligibilityQaIngressPath('GET', '/api/v1/facilities')).toBe(true);
    expect(
      isEligibilityQaIngressPath('GET', '/api/v1/coverages?patientId=x'),
    ).toBe(true);
    expect(isEligibilityQaIngressPath('POST', '/api/v1/visits')).toBe(true);
    expect(
      isEligibilityQaIngressPath(
        'POST',
        '/api/v1/visits/v1/eligibility/bypass',
      ),
    ).toBe(true);
    expect(
      isEligibilityQaIngressPath('GET', '/api/v1/reviewer-inbox/eligibility'),
    ).toBe(true);
  });

  it('rejects unrelated modules', () => {
    expect(isEligibilityQaIngressPath('GET', '/api/v1/denials')).toBe(false);
    expect(isEligibilityQaIngressPath('POST', '/api/v1/claims')).toBe(false);
    expect(
      isEligibilityQaIngressPath('GET', '/api/v1/reconciliation'),
    ).toBe(false);
    expect(isEligibilityQaIngressPath('GET', '/api/v1/health/ready')).toBe(
      false,
    );
  });
});

describe('EligibilityQaIngressMiddleware', () => {
  const ecsEnvKeys = [
    'AWS_EXECUTION_ENV',
    'ECS_CONTAINER_METADATA_URI',
    'ECS_CONTAINER_METADATA_URI_V4',
  ] as const;
  const originalEcsEnv: Record<string, string | undefined> = {};

  beforeAll(() => {
    for (const key of ecsEnvKeys) {
      originalEcsEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterAll(() => {
    for (const key of ecsEnvKeys) {
      if (originalEcsEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEcsEnv[key];
      }
    }
  });

  function run(
    env: Record<string, string | undefined>,
    req: {
      method?: string;
      originalUrl?: string;
      headers: Record<string, string | string[] | undefined>;
    },
  ) {
    const config = {
      get: (key: string) => env[key],
    };
    const middleware = new EligibilityQaIngressMiddleware(config as never);
    const next = jest.fn();
    let error: unknown;
    try {
      middleware.use(req as never, {} as never, next);
    } catch (err) {
      error = err;
    }
    return { next, error, req };
  }

  it('local development works without the AWS QA key', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'development' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          'x-user-sub': 'local-user',
          'x-tenant-id': 'local-tenant',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('local-user');
    expect(req.headers['x-tenant-id']).toBe('local-tenant');
  });

  it('no key → reject', () => {
    const { next, error } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: { 'x-user-sub': 'attacker' },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress credentials required');
    expect(String(error)).not.toContain(TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY);
  });

  it('wrong key → reject', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'wrong-secret',
          'x-user-sub': 'attacker-sub',
          'x-tenant-id': '11111111-1111-4111-8111-111111111111',
        },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress credentials required');
    expect(String(error)).not.toContain(TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY);
    expect(req.headers['x-user-sub']).toBe('attacker-sub');
    expect(req.headers['x-tenant-id']).toBe(
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('valid key → request continues with forced QA user + tenant', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
          'x-user-sub': 'attacker-sub',
          'x-tenant-id': '11111111-1111-4111-8111-111111111111',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe(TEMPORARY_ELIGIBILITY_QA_USER_SUB);
    expect(req.headers['x-tenant-id']).toBe(TEMPORARY_ELIGIBILITY_QA_TENANT_ID);
  });

  it('client x-user-sub spoof is overwritten', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/patients/lookup',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
          'x-user-sub': 'spoofed-browser-sub',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('eligibility-qa-reviewer');
    expect(req.headers['x-user-sub']).not.toBe('spoofed-browser-sub');
  });

  it('client x-tenant-id spoof is overwritten', () => {
    const spoofedTenant = '22222222-2222-4222-8222-222222222222';
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'GET',
        originalUrl: '/api/v1/facilities',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
          'x-tenant-id': spoofedTenant,
          'x-user-sub': 'spoofed-browser-sub',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-tenant-id']).toBe(
      '0ba0e864-a355-4ee1-8542-1c7f2f3ca492',
    );
    expect(req.headers['x-tenant-id']).not.toBe(spoofedTenant);
    expect(req.headers['x-user-sub']).toBe('eligibility-qa-reviewer');
  });

  it('key is never reflected in unauthorized errors', () => {
    const { error } = run(
      { NODE_ENV: 'production' },
      {
        method: 'GET',
        originalUrl: '/api/v1/facilities',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'not-the-key',
        },
      },
    );
    const message = String(error);
    expect(message).not.toContain(TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY);
    expect(message).not.toMatch(/TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY/);
  });

  it('does not gate non-Eligibility routes even when protection applies', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'GET',
        originalUrl: '/api/v1/denials',
        headers: {
          'x-user-sub': 'someone',
          'x-tenant-id': '33333333-3333-4333-8333-333333333333',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('someone');
    expect(req.headers['x-tenant-id']).toBe(
      '33333333-3333-4333-8333-333333333333',
    );
  });

  it('ECS with NODE_ENV=development still enforces the gate', () => {
    process.env.AWS_EXECUTION_ENV = 'AWS_ECS_FARGATE';
    try {
      const { next, error } = run(
        { NODE_ENV: 'development' },
        {
          method: 'POST',
          originalUrl: '/api/v1/visits',
          headers: { 'x-user-sub': 'local-user' },
        },
      );
      expect(next).not.toHaveBeenCalled();
      expect(String(error)).toContain(
        'Eligibility QA ingress credentials required',
      );
      expect(String(error)).not.toContain(TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY);
    } finally {
      delete process.env.AWS_EXECUTION_ENV;
    }
  });

  it('TenantContextMiddleware receives controlled QA tenant UUID after ingress', () => {
    const req = {
      method: 'GET',
      originalUrl: '/api/v1/facilities',
      headers: {
        [ELIGIBILITY_QA_INGRESS_HEADER]: TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
        'x-user-sub': 'spoofed-browser-sub',
        'x-tenant-id': '44444444-4444-4444-8444-444444444444',
      } as Record<string, string | string[] | undefined>,
    };

    const ingress = new EligibilityQaIngressMiddleware({
      get: (key: string) => (key === 'NODE_ENV' ? 'production' : undefined),
    } as never);
    ingress.use(req as never, {} as never, jest.fn());

    expect(req.headers['x-user-sub']).toBe(TEMPORARY_ELIGIBILITY_QA_USER_SUB);
    expect(req.headers['x-tenant-id']).toBe(TEMPORARY_ELIGIBILITY_QA_TENANT_ID);

    const resolveTenantId = jest.fn(
      (headers: Record<string, string | string[] | undefined>) => {
        const raw = headers['x-tenant-id'];
        return Array.isArray(raw) ? raw[0] : raw;
      },
    );
    const resolveForRequest = jest.fn(
      (opts: { headerTenant?: string | null }) => {
        expect(opts.headerTenant).toBe(TEMPORARY_ELIGIBILITY_QA_TENANT_ID);
        return TEMPORARY_ELIGIBILITY_QA_TENANT_ID;
      },
    );
    const tenancy = {
      resolveTenantId,
      resolveForRequest,
    } as unknown as TenancyService;
    const tenantMw = new TenantContextMiddleware(tenancy);
    const next = jest.fn();
    tenantMw.use(req as never, {} as never, next);

    expect(resolveTenantId).toHaveBeenCalled();
    expect(resolveForRequest).toHaveBeenCalledWith({
      headerTenant: TEMPORARY_ELIGIBILITY_QA_TENANT_ID,
    });
    expect(next).toHaveBeenCalled();
  });
});
