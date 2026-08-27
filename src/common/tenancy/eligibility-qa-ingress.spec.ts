import {
  ELIGIBILITY_QA_INGRESS_HEADER,
  isEligibilityQaIngressPath,
  safeEqualText,
} from './eligibility-qa-ingress';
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

  it('development + flag unset => local QA x-user-sub remains compatible', () => {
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

  it('production + flag unset + no key => rejected', () => {
    const { next, error } = run(
      { NODE_ENV: 'production' },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: { 'x-user-sub': 'attacker' },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress is not configured');
  });

  it('production + invalid key => rejected', () => {
    const { next, error, req } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
        ELIGIBILITY_QA_USER_SUB: 'eligibility-qa-reviewer',
      },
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
    expect(req.headers['x-user-sub']).toBe('attacker-sub');
  });

  it('production + valid key => forced QA identity', () => {
    const { next, error, req } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
        ELIGIBILITY_QA_USER_SUB: 'eligibility-qa-reviewer',
      },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'qa-secret',
          'x-user-sub': 'attacker-sub',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('eligibility-qa-reviewer');
    expect(safeEqualText('qa-secret', 'qa-secret')).toBe(true);
  });

  it('spoofed x-user-sub cannot override QA identity', () => {
    const { next, error, req } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_REQUIRED: 'true',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
        ELIGIBILITY_QA_USER_SUB: 'eligibility-qa-reviewer',
      },
      {
        method: 'POST',
        originalUrl: '/api/v1/patients/lookup',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'qa-secret',
          'x-user-sub': 'spoofed-browser-sub',
        },
      },
    );
    expect(error).toBeUndefined();
    expect(next).toHaveBeenCalled();
    expect(req.headers['x-user-sub']).toBe('eligibility-qa-reviewer');
    expect(req.headers['x-user-sub']).not.toBe('spoofed-browser-sub');
  });

  it('rejects Eligibility routes without the QA ingress key when required', () => {
    const { next, error } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_REQUIRED: 'true',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
        ELIGIBILITY_QA_USER_SUB: 'eligibility-qa-reviewer',
      },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: { 'x-user-sub': 'attacker' },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress credentials required');
  });

  it('fails closed when ingress key is valid but QA user sub is empty', () => {
    const { next, error } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
        ELIGIBILITY_QA_USER_SUB: '   ',
      },
      {
        method: 'POST',
        originalUrl: '/api/v1/patients/lookup',
        headers: {
          [ELIGIBILITY_QA_INGRESS_HEADER]: 'qa-secret',
          'x-user-sub': 'attacker-sub',
        },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA identity is not configured');
  });

  it('does not gate non-Eligibility routes even when protection applies', () => {
    const { next, error, req } = run(
      {
        NODE_ENV: 'production',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
      },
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

  it('development + explicit REQUIRED=true still enforces the gate', () => {
    const { next, error } = run(
      {
        NODE_ENV: 'development',
        ELIGIBILITY_QA_INGRESS_REQUIRED: 'true',
        ELIGIBILITY_QA_INGRESS_KEY: 'qa-secret',
      },
      {
        method: 'POST',
        originalUrl: '/api/v1/visits',
        headers: { 'x-user-sub': 'local-user' },
      },
    );
    expect(next).not.toHaveBeenCalled();
    expect(String(error)).toContain('Eligibility QA ingress credentials required');
  });
});
