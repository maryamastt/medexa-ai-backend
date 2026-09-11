import {
  LIVE_DEMO_REQUIRED_DATA_ITEMS,
  runControlledLiveDemoDataBootstrap,
  type LiveDemoDataInspection,
} from './live-demo-data.bootstrap';

function inspection(
  existingItems: string[],
  unsafeItems: string[] = [],
): LiveDemoDataInspection {
  return {
    existingItems,
    missingItems: LIVE_DEMO_REQUIRED_DATA_ITEMS.filter(
      (item) => !existingItems.includes(item),
    ),
    unsafeItems,
  };
}

describe('controlled live demo data bootstrap', () => {
  it('owns supporting data only and never duplicates rule bootstrap ownership', () => {
    expect(LIVE_DEMO_REQUIRED_DATA_ITEMS).toContain('patient:DEMO-1');
    expect(LIVE_DEMO_REQUIRED_DATA_ITEMS).toContain('coverage:DEMO-4');
    expect(LIVE_DEMO_REQUIRED_DATA_ITEMS.some((item) => item.startsWith('rule:'))).toBe(false);
    expect(LIVE_DEMO_REQUIRED_DATA_ITEMS.some((item) => item.startsWith('rule_version:'))).toBe(false);
  });

  it('is read-only by default and reports only canonical item keys', async () => {
    const inspect = jest.fn(async () => inspection(['tenant']));
    const applyMissing = jest.fn(async () => undefined);

    const report = await runControlledLiveDemoDataBootstrap(
      { inspect, applyMissing },
      false,
    );

    expect(report.mode).toBe('dry-run');
    expect(report.missingBefore).toContain('patient:DEMO-1');
    expect(applyMissing).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain('Fatima');
    expect(JSON.stringify(report)).not.toContain('784-');
  });

  it('applies all missing canonical items once and verifies the result', async () => {
    let state = inspection(['tenant']);
    const applyMissing = jest.fn(async (items: string[]) => {
      state = inspection([...state.existingItems, ...items]);
    });

    const report = await runControlledLiveDemoDataBootstrap(
      { inspect: async () => state, applyMissing },
      true,
    );

    expect(applyMissing).toHaveBeenCalledTimes(1);
    expect(report.appliedItems).toEqual(report.missingBefore);
    expect(report.missingAfter).toEqual([]);
    expect(report.complete).toBe(true);
  });

  it('performs zero writes when any identity conflict is unsafe', async () => {
    const applyMissing = jest.fn(async () => undefined);
    const report = await runControlledLiveDemoDataBootstrap(
      {
        inspect: async () => inspection(
          ['tenant'],
          ['app_user:reviewer:identity_conflict'],
        ),
        applyMissing,
      },
      true,
    );

    expect(report.complete).toBe(false);
    expect(report.unsafeItems).toEqual(['app_user:reviewer:identity_conflict']);
    expect(applyMissing).not.toHaveBeenCalled();
  });

  it('is an idempotent no-op when all canonical data already exists', async () => {
    const applyMissing = jest.fn(async () => undefined);
    const report = await runControlledLiveDemoDataBootstrap(
      {
        inspect: async () => inspection([...LIVE_DEMO_REQUIRED_DATA_ITEMS]),
        applyMissing,
      },
      true,
    );

    expect(report.complete).toBe(true);
    expect(report.appliedItems).toEqual([]);
    expect(applyMissing).not.toHaveBeenCalled();
  });
});
