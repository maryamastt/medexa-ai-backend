import type { Diagnosis, Case, Encounter, Patient } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  CONDITION_PROFILE_URL,
  CONDITION_PROFILE_VERSION,
  type FhirCondition,
} from '../types/condition';

export type DiagnosisRow = Diagnosis & {
  case?: (Pick<Case, 'caseRef' | 'patientId'> & {
    patient?: Pick<Patient, 'id'> | null;
  }) | null;
  encounter?: Pick<Encounter, 'id'> | null;
};

/** WP-37 — diagnosis → FHIR Condition. */
export function conditionToFhir(
  diagnosis: DiagnosisRow,
  patientIdOverride?: string | null,
): Record<string, unknown> {
  const patientId =
    patientIdOverride ??
    diagnosis.case?.patient?.id ??
    diagnosis.case?.patientId ??
    undefined;

  const extensions = [
    tenantExtension(diagnosis.tenantId),
    { url: codesys.DIAGNOSIS_TYPE_EXTENSION, valueString: diagnosis.type },
    {
      url: codesys.DIAGNOSIS_ORDINAL_EXTENSION,
      valueDecimal: diagnosis.ordinal,
    },
    {
      url: codesys.DIAGNOSIS_IS_PRIMARY_EXTENSION,
      valueBoolean: diagnosis.isPrimary,
    },
  ];
  if (diagnosis.case?.caseRef) {
    extensions.push({
      url: codesys.CASE_REF_EXTENSION,
      valueIdentifier: {
        system: idsys.CASE_REF,
        value: diagnosis.case.caseRef,
      },
    });
  }

  const encounterId = diagnosis.encounterId ?? diagnosis.encounter?.id;

  const resource: FhirCondition = {
    resourceType: 'Condition',
    id: diagnosis.id,
    meta: {
      versionId: CONDITION_PROFILE_VERSION,
      profile: [CONDITION_PROFILE_URL],
    },
    identifier: [
      { system: idsys.CONDITION_ID, value: diagnosis.id, use: 'usual' },
    ],
    clinicalStatus: {
      coding: [{ system: codesys.CONDITION_CLINICAL, code: 'active' }],
    },
    category: [
      {
        coding: [
          {
            system: codesys.CONDITION_CATEGORY,
            code: 'encounter-diagnosis',
          },
        ],
      },
    ],
    code: {
      coding: [
        {
          system: codesys.ICD10_CM,
          code: diagnosis.code,
          display: diagnosis.description,
        },
      ],
      text: diagnosis.description,
    },
    subject: patientId
      ? {
          reference: `Patient/${patientId}`,
          identifier: { system: idsys.PATIENT_ID, value: patientId },
        }
      : { display: 'unknown' },
    encounter: encounterId
      ? {
          reference: `Encounter/${encounterId}`,
          identifier: { system: idsys.ENCOUNTER_ID, value: encounterId },
        }
      : null,
    extension: extensions,
  };
  return dump(resource as unknown as Record<string, unknown>);
}

export function fhirToDiagnosisFields(
  resource: Record<string, unknown>,
  tenantId: string,
): {
  tenantId: string;
  code: string;
  description: string;
  ordinal: number;
  isPrimary: boolean;
  type: string;
} {
  const coding =
    ((resource.code as { coding?: Array<{ code?: string; display?: string }> })
      ?.coding ?? [])[0];
  const extensions =
    (resource.extension as Array<{
      url?: string;
      valueString?: string;
      valueDecimal?: number;
      valueBoolean?: boolean;
    }>) ?? [];
  const type =
    extensions.find((e) => e.url === codesys.DIAGNOSIS_TYPE_EXTENSION)?.valueString ??
    'Secondary';
  const ordinal =
    extensions.find((e) => e.url === codesys.DIAGNOSIS_ORDINAL_EXTENSION)
      ?.valueDecimal ?? 1;
  const isPrimary =
    extensions.find((e) => e.url === codesys.DIAGNOSIS_IS_PRIMARY_EXTENSION)
      ?.valueBoolean ?? false;
  return {
    tenantId,
    code: coding?.code ?? '',
    description:
      coding?.display ??
      ((resource.code as { text?: string })?.text ?? coding?.code ?? ''),
    ordinal,
    isPrimary,
    type,
  };
}
