# Group D — Canonical FHIR R4 Resource Models

Implements WP-32...WP-41 per `MEDEXA-GROUP-D-CANONICAL-FHIR-REFERENCE.md`
(source-restricted to the four official Medexa documents: HLD, SOW, LLD, API
Specification).

Group D is Medexa's internal canonical FHIR R4 data language: every ingested
encounter is normalized into FHIR R4 resources, mapped to/from the existing
Chapter 3 relational schema. It does **not** duplicate storage in opaque
JSON — the relational tables remain the queryable/RLS-enforced source of
truth; Group D resources are computed views over them plus a validation gate.

## Why Python types instead of TypeScript

The official core rule calls for a "versioned TypeScript type" per resource.
This backend is Django/Python (`apps/*`), so canonical types are implemented
here as versioned **Pydantic v2** models (`apps/group_d/types/`) instead.
The JSON Schema / StructureDefinition-lite profile in `apps/group_d/profiles/`
is the language-neutral contract: a TypeScript (or any other) client can
codegen its own type from that JSON without needing this app's Python types
directly.

## Phase plan (from the reference doc, §14)

| Phase | Scope | Status |
|---|---|---|
| 0 | Verify relational schema against LLD | Done (see `SCHEMA-VALIDATION-REPORT.md` history) |
| 1 | WP-32 Patient, WP-33 Coverage, WP-37 Encounter/Condition/Procedure | **Done** |
| 2 | WP-35 Claim (composite: case + patient + coverage + encounter + diagnosis[] + service_line[] + activity_observation[]) | **Done** — read-only (`to_fhir` only) |
| 3 | WP-39 AuditEvent, WP-40 Provenance | **Done** — both read-only (`to_fhir` only) |
| 3 | WP-41 Validation hardening | Baseline in place (structure/terminology/references/invariants for every resource above); no further hardening scheduled yet |
| 4 | WP-34 CoverageEligibilityRequest/Response, WP-36 ClaimResponse, WP-38 EOB/PaymentReconciliation | Deferred |

Phases 1-3 are the minimum Group D slice that must stabilize before Group H
(Claim Submission) consumes the canonical Claim resource.

## Layout

```text
apps/group_d/
├── types/          # Pydantic canonical FHIR shapes (not Django ORM models)
│   ├── base.py       # shared datatypes: Identifier, HumanName, Reference, Period, Money, Quantity, ...
│   ├── patient.py    # WP-32
│   ├── coverage.py   # WP-33
│   ├── encounter.py  # WP-37
│   ├── condition.py  # WP-37 (diagnosis)
│   ├── procedure.py  # WP-37 (service_line)
│   ├── claim.py      # WP-35 (composite: case + diagnosis[] + service_line[] + activity_observation[])
│   ├── audit_event.py  # WP-39
│   └── provenance.py    # WP-40
├── profiles/       # StructureDefinition-lite JSON per resource (versioned)
│   ├── patient.json
│   ├── coverage.json
│   ├── encounter.json
│   ├── condition.json
│   ├── procedure.json
│   ├── claim.json
│   ├── audit_event.json
│   └── provenance.json
├── mappers/        # DB <-> FHIR, one module per resource
│   ├── patient_mapper.py
│   ├── coverage_mapper.py
│   ├── encounter_mapper.py
│   ├── condition_mapper.py
│   ├── procedure_mapper.py
│   ├── claim_mapper.py         # to_fhir only — no reverse mapper, see claim.py docstring
│   ├── audit_event_mapper.py   # to_fhir only — audit_event is append-only/immutable
│   └── provenance_mapper.py    # to_fhir only
├── validation/      # WP-41
│   ├── registry.py     # profile + pydantic-type + invariants, by (type, version)
│   ├── validator.py    # orchestrates structure -> terminology -> refs -> invariants
│   ├── terminology.py  # fixed code-list bindings (e.g. gender, coverage.status)
│   ├── references.py   # referential integrity (literal + logical refs; resolver injected by caller)
│   ├── resolvers.py     # generic Django-ORM-backed reference resolver factory
│   ├── invariants.py   # resource-specific business rules
│   ├── errors.py        # FieldError / ValidationResult / GroupDValidationError
│   └── bootstrap.py     # registers all profiles; called from apps.py ready()
├── constants/
│   ├── identifier_systems.py  # Medexa `identifier.system` URIs
│   └── code_systems.py        # HL7 + Medexa CodeSystem/extension URIs, enum<->code maps
└── tests/
    ├── _fixtures.py    # shared Tenant/Patient/Case/Encounter builders (not a test module)
    ├── test_patient.py
    ├── test_coverage.py
    ├── test_encounter.py
    ├── test_condition.py
    ├── test_procedure.py
    ├── test_claim.py
    ├── test_audit_event.py
    └── test_provenance.py
```

## Adding a new resource (the pattern every WP follows)

1. `types/<resource>.py` — versioned Pydantic type (`PROFILE_URL`, `PROFILE_VERSION`).
2. `profiles/<resource>.json` — StructureDefinition-lite: `requiredElements`,
   `identifierBindings`, `terminologyBindings`, `references`, `invariants` (IDs only).
3. `mappers/<resource>_mapper.py` — `to_fhir(db_obj) -> dict`, and
   `apply_fhir_to_<resource>(resource: dict, ...) -> db_obj` where the LLD
   supports writing back (not every resource needs this — e.g. append-only
   `audit_event`).
4. Register in `validation/bootstrap.py::register_all()` with any resource
   invariants from `validation/invariants.py`.
5. `tests/test_<resource>.py` — round-trip (DB -> FHIR -> DB, and a second
   pass to confirm idempotency) + negative validation tests.

## Running the tests

The Supabase-bound `DATABASE_URL` role doesn't have `CREATEDB`, so
`manage.py test` needs an existing test database name it can reuse:

```powershell
$env:TEST_DATABASE_NAME="test_medexa_group_d"
python manage.py test apps.group_d --keepdb -v 2
```

A brand-new test database also needs two one-time, Supabase-specific setup
statements before migrations will apply (mirrors what already exists on the
primary `postgres` database):

```sql
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS extensions;
```

## Validation is internal shape validation only

WP-41 checks resource structure, cardinality, terminology bindings,
referential integrity, and invariants for the **canonical store**. It is
explicitly **not** the same as WP-72/WP-52 outbound BRVR/eClaim conformance,
which happens at the Group H adapter edge.
