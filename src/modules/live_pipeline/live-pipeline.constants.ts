import { isDemoRunEnabled } from '../demo_run/demo-run.constants';

export function isLivePipelineEnabled(): boolean {
  return (
    (process.env.LIVE_PIPELINE_ENABLED ?? 'false').toLowerCase() === 'true' &&
    (process.env.NODE_ENV ?? 'development') !== 'production'
  );
}

/** Frontend scenario ids → demo profile keys. */
export const SCENARIO_TO_PROFILE: Record<string, string> = {
  'DEMO-1': 'DEMO-1',
  'DEMO-2': 'DEMO-2',
  'DEMO-3': 'DEMO-3',
  'DEMO-4': 'DEMO-4',
  'DEMO-PA-DOC-REQ': 'DEMO-2',
  'DEMO-PA-APPROVE': 'DEMO-1',
  'DEMO-PA-DENY': 'DEMO-3',
  'DEMO-RECON-SHORT': 'DEMO-4',
  'DEMO-RECON-SHORTFALL': 'DEMO-4',
};

export function resolveProfileKey(scenarioOrProfile: string): string {
  const key = scenarioOrProfile.trim();
  return SCENARIO_TO_PROFILE[key] ?? key;
}
