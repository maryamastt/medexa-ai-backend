"""
FHIR `identifier.system` URIs used by Group D canonical resources.

None of the four official Medexa documents (HLD, SOW, LLD, API Specification)
publish a fixed identifier-system URI scheme for Group D — where they are
silent, this module defines Medexa's own stable, versioned URIs so mappers are
deterministic and round-trippable. These are internal conventions, not
externally published OIDs; if DHA/eClaimLink ever mandate specific URIs for
outbound use, that mapping belongs at the adapter edge (Group H / eClaimLink),
not here, per the LLD's internal/external boundary.

Reference: MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md §4 (WP-32 identifiers:
Emirates ID, MRN, passport); LLD §3.3.2.
"""
from __future__ import annotations

MEDEXA_NAMESPACE = "https://fhir.medexa.ai"

# --- Patient (WP-32) --------------------------------------------------------
EMIRATES_ID = f"{MEDEXA_NAMESPACE}/identifier/emirates-id"
MRN = f"{MEDEXA_NAMESPACE}/identifier/mrn"
PASSPORT = f"{MEDEXA_NAMESPACE}/identifier/passport"
PATIENT_ID = f"{MEDEXA_NAMESPACE}/identifier/patient-id"

# --- Coverage (WP-33) --------------------------------------------------------
MEMBER_ID = f"{MEDEXA_NAMESPACE}/identifier/member-id"
POLICY_NUMBER = f"{MEDEXA_NAMESPACE}/identifier/policy-number"
COVERAGE_ID = f"{MEDEXA_NAMESPACE}/identifier/coverage-id"

# --- Encounter / Condition / Procedure (WP-37) ------------------------------
ENCOUNTER_ID = f"{MEDEXA_NAMESPACE}/identifier/encounter-id"
CONDITION_ID = f"{MEDEXA_NAMESPACE}/identifier/condition-id"
PROCEDURE_ID = f"{MEDEXA_NAMESPACE}/identifier/procedure-id"
FACILITY_ID = f"{MEDEXA_NAMESPACE}/identifier/facility-id"
CLINICIAN_ID = f"{MEDEXA_NAMESPACE}/identifier/clinician-id"
PRIOR_AUTHORIZATION_ID = f"{MEDEXA_NAMESPACE}/identifier/prior-authorization-id"

# --- Claim (WP-35) -----------------------------------------------------------
CASE_REF = f"{MEDEXA_NAMESPACE}/identifier/case-ref"

# --- AuditEvent / Provenance (WP-39 / WP-40) --------------------------------
AUDIT_EVENT_ID = f"{MEDEXA_NAMESPACE}/identifier/audit-event-id"
PROVENANCE_ID = f"{MEDEXA_NAMESPACE}/identifier/provenance-id"
MODEL_INVOCATION_ID = f"{MEDEXA_NAMESPACE}/identifier/model-invocation-id"

# --- Shared / cross-resource -------------------------------------------------
TENANT_ID = f"{MEDEXA_NAMESPACE}/identifier/tenant-id"
