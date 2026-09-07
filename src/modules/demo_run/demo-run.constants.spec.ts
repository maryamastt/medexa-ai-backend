import { isDemoRunEnabled } from './demo-run.constants';

describe('isDemoRunEnabled', () => {
  it.each([
    ['an empty environment', {}],
    [
      'the previous production blocker settings',
      {
        PAYER_PROVIDER: 'nextcare',
        DEPLOYMENT_ENVIRONMENT: 'production',
        ELIGIBILITY_QA_MODE: 'false',
        DEMO_RUN_ENABLED: 'false',
      },
    ],
    [
      'the previous synthetic demo settings',
      {
        PAYER_PROVIDER: 'mock',
        DEPLOYMENT_ENVIRONMENT: 'development',
        ELIGIBILITY_QA_MODE: 'true',
        DEMO_RUN_ENABLED: 'true',
      },
    ],
  ])('enables demo-run with %s', (_description, env) => {
    expect(isDemoRunEnabled(env)).toBe(true);
  });
});
