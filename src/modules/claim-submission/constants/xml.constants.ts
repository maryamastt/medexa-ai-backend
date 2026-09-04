import { ActivityCodeSystem, EncounterType } from '@prisma/client';

/** LLD §3.9.5 — CPT=3, DHA service=8, DDC=9 (open enumeration beyond these). */
export const ACTIVITY_TYPE_CODE: Record<ActivityCodeSystem, string> = {
  [ActivityCodeSystem.CPT]: '3',
  [ActivityCodeSystem.DHA]: '8',
  [ActivityCodeSystem.DHA_SERVICE]: '8',
  [ActivityCodeSystem.HCPCS]: '3',
  [ActivityCodeSystem.DDC]: '9',
};

/** LLD §4.3.1 — Outpatient=1; remaining DHA class codes used for WP-24 ingest. */
export const ENCOUNTER_TYPE_CODE: Record<EncounterType, string> = {
  [EncounterType.Outpatient]: '1',
  [EncounterType.Inpatient]: '2',
  [EncounterType.Emergency]: '3',
  [EncounterType.DayCase]: '4',
};

/** XSD requires StartType/EndType; no DHA enumeration cited — dummy sample uses "1". */
export const DEFAULT_ENCOUNTER_START_TYPE = '1';
export const DEFAULT_ENCOUNTER_END_TYPE = '1';

export const DHPO_DATETIME_PATTERN =
  /^(0[1-9]|[12][0-9]|3[01])\/(0[1-9]|1[0-2])\/[0-9]{4} ([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const EMIRATES_ID_PATTERN = /^[0-9]{3}-[0-9]{4}-[0-9]{7}-[0-9]$/;

export const DISPOSITION_FLAGS = new Set([
  'TEST',
  'PRODUCTION',
  'VALIDATE_ONLY',
  'PTE_SUBMIT',
  'PTE_VALIDATE_ONLY',
  'PTE_RESPONSE',
]);
