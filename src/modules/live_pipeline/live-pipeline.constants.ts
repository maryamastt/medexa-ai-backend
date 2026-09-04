export function isLivePipelineEnabled(): boolean {
  // Lab/demo: always on (ignore LIVE_PIPELINE_ENABLED / NODE_ENV).
  return true;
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
