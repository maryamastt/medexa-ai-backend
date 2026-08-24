import type { Encounter, Patient, Case } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  ENCOUNTER_PROFILE_URL,
  ENCOUNTER_PROFILE_VERSION,
  type FhirEncounter,
} from '../types/encounter';

export type EncounterRow = Pick<
  Encounter,
  | 'id'
  | 'tenantId'
  | 'patientId'
  | 'visitId'
  | 'coverageId'
  | 'caseId'
  | 'clinicianId'
  | 'facilityId'
  | 'encounterType'
  | 'startAt'
  | 'endAt'
  | 'attestedAt'
  | 'version'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
  | 'createdBy'
  | 'updatedBy'
> & {
  patient?: Pick<Patient, 'id'> | null;
  case?: Pick<Case, 'caseRef'> | null;
};

/** WP-37 — encounter → FHIR Encounter. */
export function encounterToFhir(encounter: EncounterRow): Record<string, unknown> {
  const participants = encounter.clinicianId
    ? [
        {
          individual: {
            identifier: { system: idsys.CLINICIAN_ID, value: encounter.clinicianId },
          },
        },
      ]
    : [];

  const serviceProvider = encounter.facilityId
    ? {
        identifier: { system: idsys.FACILITY_ID, value: encounter.facilityId },
      }
    : undefined;

  const extensions = [tenantExtension(encounter.tenantId)];
  if (encounter.case?.caseRef) {
    extensions.push({
      url: codesys.CASE_REF_EXTENSION,
      valueIdentifier: {
        system: idsys.CASE_REF,
        value: encounter.case.caseRef,
      },
    });
  }

  const patientId = encounter.patientId ?? encounter.patient?.id;
  const resource: FhirEncounter = {
    resourceType: 'Encounter',
    id: encounter.id,
    meta: {
      versionId: ENCOUNTER_PROFILE_VERSION,
      profile: [ENCOUNTER_PROFILE_URL],
    },
    identifier: [
      { system: idsys.ENCOUNTER_ID, value: encounter.id, use: 'usual' },
    ],
    status: encounter.endAt ? 'finished' : 'in-progress',
    class: {
      system: codesys.ENCOUNTER_CLASS,
      code: codesys.ENCOUNTER_CLASS_DB_TO_FHIR[encounter.encounterType] ?? 'AMB',
      display: encounter.encounterType,
    },
    subject: patientId
      ? {
          reference: `Patient/${patientId}`,
          identifier: { system: idsys.PATIENT_ID, value: patientId },
        }
      : undefined,
    participant: participants,
    period: {
      start: encounter.startAt.toISOString(),
      end: encounter.endAt?.toISOString() ?? null,
    },
    serviceProvider,
    extension: extensions,
  };
  return dump(resource as unknown as Record<string, unknown>);
}
