import { DEMO_RUN_TENANT_ID } from '../demo_run/demo-run.constants';
import { DEMO_PATIENT_PROFILES } from '../demo_run/profiles/demo-patient-profiles';
import { LivePipelineReadinessService } from './live-pipeline-readiness.service';

describe('LivePipelineReadinessService rules catalog', () => {
  it('hydrates and checks executable rules for the demo tenant', async () => {
    const catalog = {
      snapshot: jest.fn(() => ({
        executable: [{ id: 'demo-rule' }],
        versions: [{ id: 'demo-version' }],
        regulatory: [],
        brvr: [{ id: 'brvr' }],
      })),
    };
    const rulesSync = { ensureTenantHydrated: jest.fn(async () => true) };
    const prisma = {
      enabled: true,
      patient: { count: jest.fn(async () => DEMO_PATIENT_PROFILES.length) },
    };
    const service = new LivePipelineReadinessService(
      catalog as never,
      rulesSync as never,
      prisma as never,
      undefined,
    );

    const result = await service.check();

    expect(rulesSync.ensureTenantHydrated).toHaveBeenCalledWith(DEMO_RUN_TENANT_ID);
    expect(catalog.snapshot).toHaveBeenCalledWith(DEMO_RUN_TENANT_ID);
    expect(result.checks.find((check) => check.key === 'rules_catalog')).toMatchObject({
      ok: true,
      detail: 'executable=1 versions=1 brvr=1',
    });
  });
});
