import {
  ActivityCodeSystem,
  type Case,
  type Encounter,
  type Patient,
  type ServiceLine,
} from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  PROCEDURE_PROFILE_URL,
  PROCEDURE_PROFILE_VERSION,
  type FhirProcedure,
} from '../types/procedure';

const CODE_SYSTEM_DB_TO_FHIR: Record<string, string> = {
  [ActivityCodeSystem.CPT]: codesys.CPT,
  [ActivityCodeSystem.DHA]: codesys.DHA_SERVICE,
};

export type ServiceLineRow = Pick<
  ServiceLine,
  | 'id'
  | 'tenantId'
  | 'encounterId'
  | 'caseId'
  | 'activityId'
  | 'code'
  | 'codeSystem'
  | 'description'
  | 'quantity'
  | 'netAed'
  | 'clinicianId'
  | 'authRequired'
  | 'docReady'
  | 'priorAuthorizationId'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
  | 'createdBy'
  | 'updatedBy'
> & {
  case?: (Pick<Case, 'caseRef' | 'patientId' | 'encounterId'> & {
    patient?: Pick<Patient, 'id'> | null;
    encounter?: Pick<Encounter, 'id'> | null;
  }) | null;
  encounter?: Pick<Encounter, 'id'> | null;
};

/** WP-37 — service_line → FHIR Procedure. */
export function procedureToFhir(
  line: ServiceLineRow,
  patientIdOverride?: string | null,
): Record<string, unknown> {
  const patientId =
    patientIdOverride ??
    line.case?.patient?.id ??
    line.case?.patientId ??
    undefined;
  const encounterId =
    line.encounterId ??
    line.encounter?.id ??
    line.case?.encounterId ??
    line.case?.encounter?.id ??
    undefined;

  const identifiers = [
    { system: idsys.PROCEDURE_ID, value: line.id, use: 'usual' },
  ];
  if (line.priorAuthorizationId) {
    identifiers.push({
      system: idsys.PRIOR_AUTHORIZATION_ID,
      value: line.priorAuthorizationId,
      use: 'usual',
    });
  }

  const performers = line.clinicianId
    ? [
        {
          actor: {
            identifier: { system: idsys.CLINICIAN_ID, value: line.clinicianId },
          },
        },
      ]
    : [];

  const codeSystem =
    CODE_SYSTEM_DB_TO_FHIR[line.codeSystem] ?? codesys.CPT;

  const resource: FhirProcedure = {
    resourceType: 'Procedure',
    id: line.id,
    meta: {
      versionId: PROCEDURE_PROFILE_VERSION,
      profile: [PROCEDURE_PROFILE_URL],
    },
    identifier: identifiers,
    status: 'completed',
    code: {
      coding: [
        {
          system: codeSystem,
          code: line.code,
          display: line.description,
        },
      ],
      text: line.description,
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
    performer: performers,
    extension: [
      tenantExtension(line.tenantId),
      {
        url: codesys.PROCEDURE_QUANTITY_EXTENSION,
        valueDecimal: Number(line.quantity.toString()),
      },
      {
        url: codesys.PROCEDURE_NET_AMOUNT_EXTENSION,
        valueMoney: { value: Number(line.netAed.toString()) },
      },
      {
        url: codesys.PROCEDURE_AUTH_REQUIRED_EXTENSION,
        valueBoolean: line.authRequired,
      },
      {
        url: codesys.PROCEDURE_DOC_READY_EXTENSION,
        valueBoolean: line.docReady,
      },
    ],
  };
  return dump(resource as unknown as Record<string, unknown>);
}
