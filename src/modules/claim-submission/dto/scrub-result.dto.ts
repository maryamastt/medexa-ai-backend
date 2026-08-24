export type ScrubFindingDto = {
  ruleId: string;
  severity: 'BLOCKER' | 'WARNING';
  field: string;
  message: string;
  requiredFix: string | null;
  value: string | null;
};

export type ScrubResultDto = {
  passed: boolean;
  blockers: ScrubFindingDto[];
  warnings: ScrubFindingDto[];
  registerVersion: string;
  scrubbedAt: string;
};
