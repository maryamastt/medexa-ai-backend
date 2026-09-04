import { ActivityCodeSystem, EncounterType } from '@prisma/client';

/**
 * DHA eAuthorization PriorRequest encounter types (official ISAHD circular).
 * Differs from Claim.Submission mapping in LLD §4.3.1 — pre-auth uses its own enum.
 * 1=Inpatient, 2=Outpatient, 3=Emergency
 */
export const PREAUTH_ENCOUNTER_TYPE_CODE: Record<EncounterType, string> = {
  [EncounterType.Inpatient]: '1',
  [EncounterType.Outpatient]: '2',
  [EncounterType.Emergency]: '3',
  [EncounterType.DayCase]: '2',
};

/** Activity type codes in PriorRequest — 3=CPT, 5=Drugs, 8=Service */
export const PREAUTH_ACTIVITY_TYPE_CODE: Record<ActivityCodeSystem, string> = {
  [ActivityCodeSystem.CPT]: '3',
  [ActivityCodeSystem.DDC]: '5',
  [ActivityCodeSystem.DHA]: '8',
  [ActivityCodeSystem.DHA_SERVICE]: '8',
  [ActivityCodeSystem.HCPCS]: '3',
};

/** Drug / DDC barcode pattern → activity type 5 */
export const PREAUTH_DRUG_ACTIVITY_TYPE = '5';

export const PREAUTH_DISPOSITION_FLAGS = new Set([
  'TEST',
  'PRODUCTION',
  'VALIDATE_ONLY',
]);
