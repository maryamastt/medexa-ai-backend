"""
Terminology bindings for Group D canonical resources.

Where a resource maps to a FHIR R4 core element with a fixed HL7 value set
(e.g. Patient.gender), that HL7 system/codes are used as-is — this is FHIR R4
structure, not a Medexa invention. Where the DB stores a Medexa-specific
enum (apps.common.enums) that doesn't correspond to an HL7 value set, a
Medexa CodeSystem URI is minted, mirroring the identifier-system convention
in identifier_systems.py.

Reference: MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md; LLD §3.5 (enums).
"""
from __future__ import annotations

MEDEXA_NAMESPACE = "https://fhir.medexa.ai"

# --- FHIR R4 core (HL7) ------------------------------------------------------
ADMINISTRATIVE_GENDER = "http://hl7.org/fhir/administrative-gender"
CLAIM_USE = "http://hl7.org/fhir/claim-use"
CLAIM_TYPE = "http://terminology.hl7.org/CodeSystem/claim-type"
IDENTIFIER_TYPE = "http://terminology.hl7.org/CodeSystem/v2-0203"
CONTACT_POINT_SYSTEM = "http://hl7.org/fhir/contact-point-system"
PATIENT_NATIONALITY_EXTENSION = (
    "http://hl7.org/fhir/StructureDefinition/patient-nationality"
)
COVERAGE_COPAY_TYPE = "http://terminology.hl7.org/CodeSystem/coverage-copay-type"
ENCOUNTER_CLASS = "http://terminology.hl7.org/CodeSystem/v3-ActCode"
CONDITION_CATEGORY = "http://terminology.hl7.org/CodeSystem/condition-category"
CONDITION_CLINICAL = "http://terminology.hl7.org/CodeSystem/condition-clinical"
EX_DIAGNOSISTYPE = "http://terminology.hl7.org/CodeSystem/ex-diagnosistype"
AUDIT_EVENT_ACTION = "http://hl7.org/fhir/audit-event-action"
AUDIT_EVENT_OUTCOME = "http://hl7.org/fhir/audit-event-outcome"
PROVENANCE_PARTICIPANT_TYPE = "http://terminology.hl7.org/CodeSystem/provenance-participant-type"

# --- Medexa extensions (LLD §3.9.3 Person.Register.Member attributes with no
# FHIR R4 Coverage core element) ----------------------------------------------
COVERAGE_NETWORK_STATUS_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-network-status"
COVERAGE_CONTRACT_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-contract"
COVERAGE_POLICY_START_DATE_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-policy-start-date"
COVERAGE_RENEWAL_DATE_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-renewal-date"
COVERAGE_EXPIRY_DATE_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-expiry-date"
COVERAGE_GROSS_PREMIUM_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-gross-premium"
COVERAGE_POLICY_HOLDER_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-policy-holder"
COVERAGE_COMPANY_ID_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-company-id"
COVERAGE_RELATION_TO_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-relation-to"
COVERAGE_REFERRAL_REQUIRED_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/coverage-referral-required"

# --- Medexa extensions: Encounter (WP-37) -----------------------------------
CASE_REF_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/case-ref"

# --- Medexa extensions: Condition / diagnosis (WP-37) -----------------------
DIAGNOSIS_TYPE_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-type"
DIAGNOSIS_ORDINAL_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-ordinal"
DIAGNOSIS_IS_PRIMARY_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/diagnosis-is-primary"

# --- Medexa extensions: AuditEvent (WP-39) ----------------------------------
# apps.common.enums.AuditAction — Medexa business event classification with
# no HL7 audit-event-type equivalent (DICOM's audit-event-type value set is
# imaging-workflow specific, not applicable here).
AUDIT_ACTION_TYPE = f"{MEDEXA_NAMESPACE}/CodeSystem/audit-action"
AUDIT_EVENT_SEQUENCE_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/audit-event-sequence"
AUDIT_EVENT_HASH_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/audit-event-hash"
AUDIT_EVENT_PREV_HASH_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/audit-event-prev-hash"
AUDIT_EVENT_REASON_CATEGORY_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/audit-event-reason-category"
AUDIT_EVENT_REASON_NOTES_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/audit-event-reason-notes"

# --- Medexa extensions: Provenance (WP-40) ----------------------------------
PROVENANCE_RULE_CITED_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/provenance-rule-cited"
PROVENANCE_MODEL_INVOCATION_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/provenance-model-invocation"

# --- Medexa extensions: Procedure / service_line (WP-37) --------------------
PROCEDURE_QUANTITY_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-quantity"
PROCEDURE_MODIFIER_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-modifier"
PROCEDURE_NET_AMOUNT_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-net-amount"
PROCEDURE_REQUESTED_AMOUNT_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-requested-amount"
PROCEDURE_APPROVED_AMOUNT_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-approved-amount"
PROCEDURE_AUTH_REQUIRED_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-auth-required"
PROCEDURE_AUTH_DECISION_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-auth-decision"
PROCEDURE_DOC_READY_EXTENSION = f"{MEDEXA_NAMESPACE}/StructureDefinition/procedure-doc-ready"

# --- Medexa / DB dictionary code systems ------------------------------------
CPT = f"{MEDEXA_NAMESPACE}/CodeSystem/cpt-dha-service"
DHA_SERVICE = f"{MEDEXA_NAMESPACE}/CodeSystem/dha-service"
ICD10_CM = f"{MEDEXA_NAMESPACE}/CodeSystem/icd10cm"
PAYER = f"{MEDEXA_NAMESPACE}/CodeSystem/payer"
TPA = f"{MEDEXA_NAMESPACE}/CodeSystem/tpa"
REF_OBSERVATION_CODE = f"{MEDEXA_NAMESPACE}/CodeSystem/ref-observation-code"

# apps.common.enums.EncounterType -> HL7 v3-ActCode (Encounter.class).
ENCOUNTER_CLASS_DB_TO_FHIR = {
    "Outpatient": "AMB",
    "Inpatient": "IMP",
    "Emergency": "EMER",
    "DayCase": "SS",
}
ENCOUNTER_CLASS_FHIR_TO_DB = {v: k for k, v in ENCOUNTER_CLASS_DB_TO_FHIR.items()}

# apps.common.enums.Gender ("Male"/"Female"/"Other"/"Unknown") -> HL7
# administrative-gender ("male"/"female"/"other"/"unknown").
GENDER_DB_TO_FHIR = {
    "Male": "male",
    "Female": "female",
    "Other": "other",
    "Unknown": "unknown",
}
GENDER_FHIR_TO_DB = {v: k for k, v in GENDER_DB_TO_FHIR.items()}
