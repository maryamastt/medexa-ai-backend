import {
  ELIGIBILITY_QA_INGRESS_HEADER,
  isEligibilityQaIngressPath,
} from './eligibility-qa-ingress';
import {
  TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
  TEMPORARY_ELIGIBILITY_QA_USER_SUB,
} from './eligibility-qa-ingress-credentials';
import { EligibilityQaIngressMiddleware } from './eligibility-qa-ingress.middleware';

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
        headers: { 'x-user-sub': 'local-user' },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('local-user');
  });

  it('production/AWS missing header -> 401', () => {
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

  it('production wrong key -> 401', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'wrong-secret',
          'x-user-sub': 'attacker-sub',
        },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress credentials required');
    expect(String(error)).not.toContain(TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY);
    expect(req.headers['x-user-sub']).toBe('attacker-sub');
  });

  it('production correct key -> request continues with forced QA identity', () => {
    const { next, error, req } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY,
          'x-user-sub': 'attacker-sub',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe(TEMPORARY_ELIGIBILITY_QA_USER_SUB);
  });

  it('spoofed x-user-sub is replaced by eligibility-qa-reviewer', () => {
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
        headers: { 'x-user-sub': 'someone' },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('someone');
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
});
