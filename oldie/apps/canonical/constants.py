"""BIG 4 constants — do not invent systems or error codes."""

from __future__ import annotations

PROFILE_VERSION = "medexa-canonical-1.0"

# LLD §4.5 / SOW WP-32
EMIRATES_ID_SYSTEM = "http://dha.gov.ae/emirates-id"
EMIRATES_ID_TYPE = "EMIRATES_ID"

# API Spec §4.5 TokenizedIdentifier.type
IDENTIFIER_TYPES = frozenset(
    {"EMIRATES_ID", "MEMBER_ID", "POLICY_NUMBER", "MRN", "PASSPORT"}
)

# API Spec §3.13
CODE_VALIDATION_FAILED = "VALIDATION_FAILED"
CODE_INVALID_CODE = "INVALID_CODE"
CODE_DOMAIN_RULE = "DOMAIN_RULE_VIOLATION"
CODE_VERSION_CONFLICT = "VERSION_CONFLICT"

# API Spec §4.4 CodeableValue.system
TERMINOLOGY_SYSTEMS = frozenset(
    {
        "ICD-10-CM",
        "CPT",
        "HCPCS",
        "DDC",
        "CDT",
        "IR-DRG",
        "DHA-SERVICE",
        "DHA-DENIAL",
        "LOINC",
    }
)

# Paths that must never appear in error details.value (API Spec §3.11)
PHI_PATH_MARKERS = (
    "emirates",
    "identifier",
    "member",
    "policy",
    "passport",
    "name",
    "phone",
    "telecom",
)

# HLD: who was allowed to *decide* (Claude may only explain)
DECIDING_AGENTS = frozenset({"rule", "human", "system", "model"})