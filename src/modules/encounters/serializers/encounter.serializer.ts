import {
  ActivityCodeSystem,
  DiagnosisType,
  EncounterType,
  type ActivityObservation,
  type Diagnosis,
  type Encounter,
  type ServiceLine,
  type SupportingDocument,
} from '@prisma/client';
import { isDocumentSubmissionReady } from '../../documents/serializers/document.serializer';

export const API_CLASS_TO_DB: Record<string, EncounterType> = {
  OUTPATIENT: EncounterType.Outpatient,
  INPATIENT: EncounterType.Inpatient,
  EMERGENCY: EncounterType.Emergency,
  DAY_CASE: EncounterType.DayCase,
};

export const DB_CLASS_TO_API: Record<EncounterType, string> = {
  [EncounterType.Outpatient]: 'OUTPATIENT',
  [EncounterType.Inpatient]: 'INPATIENT',
  [EncounterType.Emergency]: 'EMERGENCY',
  [EncounterType.DayCase]: 'DAY_CASE',
};

export const API_DX_TO_DB: Record<string, DiagnosisType> = {
  PRINCIPAL: DiagnosisType.Principal,
  SECONDARY: DiagnosisType.Secondary,
  ADMITTING: DiagnosisType.Admitting,
};

export const DB_DX_TO_API: Record<DiagnosisType, string> = {
  [DiagnosisType.Principal]: 'PRINCIPAL',
  [DiagnosisType.Secondary]: 'SECONDARY',
  [DiagnosisType.Admitting]: 'ADMITTING',
};

export const API_CODE_SYSTEM_TO_DB: Record<string, ActivityCodeSystem> = {
  CPT: ActivityCodeSystem.CPT,
  'DHA-SERVICE': ActivityCodeSystem.DHA,
  DHA: ActivityCodeSystem.DHA,
  HCPCS: ActivityCodeSystem.CPT, // TEMPORARY until WP-27 expands ActivityCodeSystem
  DDC: ActivityCodeSystem.DDC,
};

export const DB_CODE_SYSTEM_TO_API: Record<ActivityCodeSystem, string> = {
  [ActivityCodeSystem.CPT]: 'CPT',
  [ActivityCodeSystem.DHA]: 'DHA-SERVICE',
  [ActivityCodeSystem.DHA_SERVICE]: 'DHA-SERVICE',
  [ActivityCodeSystem.HCPCS]: 'HCPCS',
  [ActivityCodeSystem.DDC]: 'DDC',
};

export type EncounterDetail = Encounter & {
  diagnoses: Diagnosis[];
  serviceLines: (ServiceLine & { observations: ActivityObservation[] })[];
  supportingDocuments: SupportingDocument[];
};

function serializeObservation(o: ActivityObservation) {
  return {
    id: o.id,
    type: o.obsType,
    code: o.code,
    value: o.value,
    valueType: o.valueType,
    fileS3Key: o.fileS3Key,
  };
}

function serializeDiagnosis(d: Diagnosis) {
  return {
    id: d.id,
    type: DB_DX_TO_API[d.type],
    code: d.code,
    description: d.description,
    isPrimary: d.isPrimary,
    ordinal: d.ordinal,
  };
}

function serializeServiceLine(line: ServiceLine & { observations: ActivityObservation[] }) {
  return {
    id: line.id,
    activityId: line.activityId || line.id,
    code: line.code,
    codeSystem: DB_CODE_SYSTEM_TO_API[line.codeSystem as ActivityCodeSystem] ?? line.codeSystem,
    description: line.description,
    quantity: Number(line.quantity.toString()),
    net: Number(line.netAed.toString()),
    clinicianLicenceId: line.clinicianId,
    priorAuthorizationId: line.priorAuthorizationId,
    docReady: line.docReady,
    observations: line.observations.map(serializeObservation),
  };
}

function serializeDocumentMeta(doc: SupportingDocument) {
  return {
    id: doc.id,
    kind: doc.kind,
    filename: doc.filename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    scanStatus: doc.scanStatus,
    submissionReady: isDocumentSubmissionReady(doc.scanStatus),
    uploadedAt: doc.uploadedAt?.toISOString() ?? null,
    version: doc.version,
  };
}

export function serializeEncounter(row: EncounterDetail) {
  return {
    id: row.id,
    patientId: row.patientId,
    coverageId: row.coverageId,
    class: DB_CLASS_TO_API[row.encounterType],
    facilityId: row.facilityId,
    clinician: row.clinicianId,
    period: {
      start: row.startAt.toISOString(),
      end: row.endAt?.toISOString() ?? null,
    },
    status: row.attestedAt ? 'ATTESTED' : 'OPEN',
    attestedAt: row.attestedAt?.toISOString() ?? null,
    version: row.version,
    diagnoses: [...row.diagnoses]
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(serializeDiagnosis),
    serviceLines: row.serviceLines.map(serializeServiceLine),
    documents: row.supportingDocuments.map(serializeDocumentMeta),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
