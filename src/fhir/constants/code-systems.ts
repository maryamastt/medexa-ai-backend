/** Terminology / CodeSystem URIs for Group D canonical resources. */
export const MEDEXA_NAMESPACE = 'https://fhir.medexa.ai';

export const ADMINISTRATIVE_GENDER = 'http://hl7.org/fhir/administrative-gender';
export const CLAIM_USE = 'http://hl7.org/fhir/claim-use';
export const CLAIM_TYPE = 'http://terminology.hl7.org/CodeSystem/claim-type';
export const ENCOUNTER_CLASS = 'http://terminology.hl7.org/CodeSystem/v3-ActCode';
export const CONDITION_CATEGORY = 'http://terminology.hl7.org/CodeSystem/condition-category';
export const CONDITION_CLINICAL = 'http://terminology.hl7.org/CodeSystem/condition-clinical';
export const EX_DIAGNOSISTYPE = 'http://terminology.hl7.org/CodeSystem/ex-diagnosistype';
export const PATIENT_NATIONALITY_EXTENSION =
  'http://hl7.org/fhir/StructureDefinition/patient-nationality';

export const CASE_REF_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/case-ref`;
export const DIAGNOSIS_TYPE_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-type`;
export const DIAGNOSIS_ORDINAL_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-ordinal`;
export const DIAGNOSIS_IS_PRIMARY_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-is-primary`;

export const AUDIT_ACTION_TYPE = `${MEDEXA_NAMESPACE}/CodeSystem/audit-action`;
export const AUDIT_EVENT_SEQUENCE_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/audit-event-sequence`;
export const AUDIT_EVENT_HASH_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/audit-event-hash`;
export const AUDIT_EVENT_PREV_HASH_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/audit-event-prev-hash`;

export const PROVENANCE_RULE_CITED_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/provenance-rule-cited`;
export const PROVENANCE_MODEL_INVOCATION_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/provenance-model-invocation`;

export const PROCEDURE_QUANTITY_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/procedure-quantity`;
export const PROCEDURE_NET_AMOUNT_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/procedure-net-amount`;
export const PROCEDURE_AUTH_REQUIRED_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/procedure-auth-required`;
export const PROCEDURE_DOC_READY_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/procedure-doc-ready`;

export const CPT = `${MEDEXA_NAMESPACE}/CodeSystem/cpt-dha-service`;
export const DHA_SERVICE = `${MEDEXA_NAMESPACE}/CodeSystem/dha-service`;
export const ICD10_CM = `${MEDEXA_NAMESPACE}/CodeSystem/icd10cm`;
export const PAYER = `${MEDEXA_NAMESPACE}/CodeSystem/payer`;
export const TPA = `${MEDEXA_NAMESPACE}/CodeSystem/tpa`;
export const REF_OBSERVATION_CODE = `${MEDEXA_NAMESPACE}/CodeSystem/ref-observation-code`;

export const TENANT_ID_EXTENSION = `${MEDEXA_NAMESPACE}/StructureDefinition/tenant-id`;

export const ENCOUNTER_CLASS_DB_TO_FHIR: Record<string, string> = {
  Outpatient: 'AMB',
  Inpatient: 'IMP',
  Emergency: 'EMER',
  DayCase: 'SS',
};

export const ENCOUNTER_CLASS_FHIR_TO_DB: Record<string, string> = {
  AMB: 'Outpatient',
  IMP: 'Inpatient',
  EMER: 'Emergency',
  SS: 'DayCase',
};

export const GENDER_DB_TO_FHIR: Record<string, string> = {
  Male: 'male',
  Female: 'female',
  Other: 'other',
  Unknown: 'unknown',
};

export const GENDER_FHIR_TO_DB: Record<string, string> = {
  male: 'Male',
  female: 'Female',
  other: 'Other',
  unknown: 'Unknown',
};
