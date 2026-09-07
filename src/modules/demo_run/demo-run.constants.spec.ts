import { isDemoRunEnabled } from './demo-run.constants';

describe('isDemoRunEnabled', () => {
  const syntheticDemoEnvironment: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PAYER_PROVIDER: 'mock',
    DEPLOYMENT_ENVIRONMENT: 'development',
    ELIGIBILITY_QA_MODE: 'true',
  };

  it('enables the synthetic demo stack without DEMO_RUN_ENABLED', () => {
    expect(isDemoRunEnabled(syntheticDemoEnvironment)).toBe(true);
  });

  it('keeps a real production payer configuration disabled', () => {
    expect(
      isDemoRunEnabled({
        ...syntheticDemoEnvironment,
        PAYER_PROVIDER: 'nextcare',
        DEPLOYMENT_ENVIRONMENT: 'production',
        ELIGIBILITY_QA_MODE: 'false',
        DEMO_RUN_ENABLED: 'true',
      }),
    ).toBe(false);
  });

  it('fails closed when any required safety signal is missing', () => {
    expect(
      isDemoRunEnabled({
        NODE_ENV: 'production',
        PAYER_PROVIDER: 'mock',
        DEPLOYMENT_ENVIRONMENT: 'development',
      }),
    ).toBe(false);
  });

  it('preserves DEMO_RUN_ENABLED=false as an explicit disable', () => {
    expect(
      isDemoRunEnabled({
        ...syntheticDemoEnvironment,
        DEMO_RUN_ENABLED: 'false',
      }),
    ).toBe(false);
  });

  it('does not allow DEMO_RUN_ENABLED=true to bypass safety signals', () => {
    expect(
      isDemoRunEnabled({
        DEMO_RUN_ENABLED: 'true',
        PAYER_PROVIDER: 'mock',
        DEPLOYMENT_ENVIRONMENT: 'production',
        ELIGIBILITY_QA_MODE: 'true',
      }),
    ).toBe(false);
  });
});
