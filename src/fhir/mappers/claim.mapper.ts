import {
  DiagnosisType,
  type ActivityObservation,
  type Coverage,
  type Diagnosis,
  type Encounter,
  type Patient,
  type Payer,
  type Case,
} from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  CLAIM_PROFILE_URL,
  CLAIM_PROFILE_VERSION,
  type ClaimSupportingInfo,
  type ClaimUse,
  type FhirClaim,
} from '../types/claim';

const CODE_SYSTEM_DB_TO_FHIR: Record<string, string> = {
  CPT: codesys.CPT,
  DHA: codesys.DHA_SERVICE,
};

export type CaseForClaimMapper = Pick<Case, 'id' | 'caseRef' | 'createdAt' | 'tenantId'> & {
  payer: Pick<Payer, 'payerCode' | 'name'>;
  patient?: Pick<Patient, 'id'> | null;
  encounter?: Pick<Encounter, 'id' | 'startAt' | 'endAt'> | null;
  coverage?: (Pick<Coverage, 'id' | 'memberId'> & { memberId: string | null }) | null;
  diagnoses: Array<
    Pick<Diagnosis, 'id' | 'ordinal' | 'type' | 'code' | 'description'>
  >;
  serviceLines: Array<{
    id: string;
    code: string;
    description: string;
    quantity: { toString(): string };
    netAed: { toString(): string };
    codeSystem: string;
    observations?: Array<Pick<ActivityObservation, 'obsType' | 'code' | 'value'>>;
  }>;
};

export type ClaimMapperOptions = {
  /** Defaults to claim. Use preauthorization for WP-35 prior-auth path. */
  use?: ClaimUse;
  status?: string;
};

/**
 * WP-35 — Case aggregate → canonical FHIR Claim (read-only; no side effects).
 * ONE type covers use=claim | preauthorization.
 */
export function caseToFhirClaim(
  caseRow: CaseForClaimMapper,
  options: ClaimMapperOptions = {},
): Record<string, unknown> {
  const use: ClaimUse = options.use ?? 'claim';
  const status = options.status ?? 'active';
  const serviceLines = caseRow.serviceLines;
  const diagnoses = [...caseRow.diagnoses].sort((a, b) => a.ordinal - b.ordinal);

  const claimDiagnoses = diagnoses.map((dx) => ({
    sequence: dx.ordinal,
    diagnosisReference: {
      reference: `Condition/${dx.id}`,
      identifier: { system: idsys.CONDITION_ID, value: dx.id },
    },
    type:
      dx.type === DiagnosisType.Principal
        ? [
            {
              coding: [{ system: codesys.EX_DIAGNOSISTYPE, code: 'principal' }],
            },
          ]
        : [],
  }));

  const encounterRefs = caseRow.encounter
    ? [
        {
          reference: `Encounter/${caseRow.encounter.id}`,
          identifier: { system: idsys.ENCOUNTER_ID, value: caseRow.encounter.id },
        },
      ]
    : [];

  const supportingInfo: ClaimSupportingInfo[] = [];
  const infoSequencesByLine = new Map<string, number[]>();
  let infoSeq = 1;
  for (const line of serviceLines) {
    for (const obs of line.observations ?? []) {
      supportingInfo.push({
        sequence: infoSeq,
        category: { text: obs.obsType },
        code: {
          coding: [
            {
              system: codesys.REF_OBSERVATION_CODE,
              code: obs.code,
            },
          ],
        },
        valueString: obs.value,
      });
      const list = infoSequencesByLine.get(line.id) ?? [];
      list.push(infoSeq);
      infoSequencesByLine.set(line.id, list);
      infoSeq += 1;
    }
  }

  const procedures = serviceLines.map((line, idx) => ({
    sequence: idx + 1,
    procedureReference: {
      reference: `Procedure/${line.id}`,
      identifier: { system: idsys.PROCEDURE_ID, value: line.id },
    },
  }));

  let totalNet = 0;
  const items = serviceLines.map((line, idx) => {
    const quantity = Number(line.quantity.toString()) || 1;
    const net = Number(line.netAed.toString());
    totalNet += net;
    const codeSystem =
      CODE_SYSTEM_DB_TO_FHIR[String(line.codeSystem)] ?? codesys.CPT;
    return {
      sequence: idx + 1,
      productOrService: {
        coding: [
          {
            system: codeSystem,
            code: line.code,
            display: line.description,
          },
        ],
        text: line.description,
      },
      procedureSequence: [idx + 1],
      informationSequence: infoSequencesByLine.get(line.id) ?? [],
      encounter: encounterRefs,
      quantity: { value: quantity },
      unitPrice: quantity ? { value: net / quantity } : null,
      net: { value: net },
    };
  });

  const patientId = caseRow.patient?.id ?? caseRow.id;
  const billablePeriod =
    caseRow.encounter?.startAt != null
      ? {
          start: caseRow.encounter.startAt.toISOString(),
          end: caseRow.encounter.endAt?.toISOString() ?? null,
        }
      : null;

  const resource: FhirClaim = {
    resourceType: 'Claim',
    id: caseRow.id,
    meta: { versionId: CLAIM_PROFILE_VERSION, profile: [CLAIM_PROFILE_URL] },
    identifier: [{ system: idsys.CASE_REF, value: caseRow.caseRef, use: 'usual' }],
    status,
    type: {
      coding: [{ system: codesys.CLAIM_TYPE, code: 'professional' }],
    },
    use,
    patient: {
      reference: `Patient/${patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: patientId },
    },
    created: caseRow.createdAt.toISOString(),
    insurer: {
      identifier: { system: codesys.PAYER, value: caseRow.payer.payerCode },
      display: caseRow.payer.name,
    },
    billablePeriod,
    total: items.length ? { value: totalNet } : null,
    diagnosis: claimDiagnoses,
    procedure: procedures,
    insurance: caseRow.coverage
      ? [
          {
            sequence: 1,
            focal: true,
            coverage: {
              reference: `Coverage/${caseRow.coverage.id}`,
              identifier: {
                system: idsys.COVERAGE_ID,
                value: caseRow.coverage.id,
              },
            },
          },
        ]
      : [],
    supportingInfo,
    item: items,
    extension: [tenantExtension(caseRow.tenantId)],
  };

  return dump(resource as unknown as Record<string, unknown>);
}
