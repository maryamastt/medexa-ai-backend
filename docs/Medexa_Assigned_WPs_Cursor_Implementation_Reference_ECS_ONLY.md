# Medexa — Cursor Implementation Reference (Condensed)

**Scope owned by my team:** WP-167, WP-169, WP-176, WP-28, WP-29, WP-177 only  
**Official sources:** Medexa HLD, SOW, LLD Rev. B, API Specification  
**Technical deployment decision:** AWS `us-east-1` (N. Virginia) — NestJS on ECS → Amazon Transcribe → Amazon Bedrock → PostgreSQL/pgvector  
**Goal:** Compact implementation context for Cursor without losing required behavior, ownership boundaries, official contracts, or AWS decisions.

---

# 1. Ownership Boundary

## MY TEAM

- **WP-167** — Patient Check-in & Visit Creation
- **WP-169** — Emergency Bypass & Retrospective Reconciliation
- **WP-176** — Prior Signed Notes / Continuity of Care
- **WP-28** — Ambient Scribe / Live Transcription
- **WP-29** — SOAP Generation & Clinician Review
- **WP-177** — Consultation Note Presentation / Export / Payer Audit

## OTHER TEAM — integration only

Do **not** implement:

- WP-168 Eligibility at check-in
- WP-170 Five-section Consultation Note
- WP-171 Physician Signature / Immutability / Coding Finalisation
- WP-172 Service Orders / Time Measurement
- WP-173 Prior-Authorization Service Gate
- WP-174 Patient Notification
- WP-175 Documentation Query / Addendum
- WP-30 Coding Intelligence
- WP-31 Case / RCM Handoff
- WP-53–60 Eligibility internals
- WP-61–70 Pre-Auth internals
- WP-151–155 Document Room internals
- WP-164 AI invocation logging infrastructure

**Rule:** If a detail is unsupported by official Medexa documents, write:

> **Not specified in the official Medexa documents.**

---

# 2. Official Requirements vs Technical Decisions

## Official Medexa flow

```text
Visit first -> eligibility -> encounter -> service order -> pre-auth ->
consultation note -> physician signature -> case -> revenue cycle
```

Group R (WP-167–177) corrects older timing:

- Eligibility belongs to the **visit at check-in**.
- Prior authorization gates the **service before performance**.
- SOAP and Consultation Note are separate.
- Consultation Note is the clinical document of record.
- Physician signature finalises coding and creates the case.
- Case must **not** re-enter eligibility.

## Finalized technical architecture

```text
AWS Region: us-east-1 (N. Virginia)
```

Current implementation stack:

| Concern | Technical Decision |
|---|---|
| Backend/API | **NestJS on Amazon ECS** |
| Speech-to-Text | **Amazon Transcribe** |
| AI extraction / SOAP | **Amazon Bedrock** |
| Relational data | **Amazon RDS PostgreSQL** |
| ICD/CPT semantic retrieval | **PostgreSQL + pgvector** |

### Current technical flow

```text
NestJS on ECS
   ↓
Amazon Transcribe
   ↓
Amazon Bedrock
   ↓
PostgreSQL / pgvector
```

No Lambda-based processing is used in the current flow.

### Important conflict

Official HLD/LLD require UAE-resident PHI / `me-central-1`.  
Current technical decision is `us-east-1`.

**Do not hide this conflict or claim us-east-1 satisfies the original residency requirement.**

---

# 3. End-to-End Flow

```text
PATIENT
  |
  v
[MY] WP-167 Check-in / Visit
  |
  v
[OTHER] WP-168 Eligibility
  |
  +--> Emergency only -> [MY] WP-169 Bypass
  |
  v
ELIGIBLE / BYPASSED
  |
  v
[MY] WP-176 Prior Signed Notes
  |
  v
[MY] WP-28 Ambient Audio -> Transcript
  |
  v
[MY] WP-29 SOAP Draft + Clinician Review
  |
  v
[OTHER] WP-170 Consultation Note
  |
  v
[OTHER] WP-172 Service Orders / Actual Time
  |
  v
[OTHER] WP-173 Pre-Auth Gate
  |
  v
[OTHER] WP-174 Patient Notification
  |
  v
Service Performed
  |
  v
[OTHER] WP-171 Physician Signature
  |     - finalise coding
  |     - lock note
  |     - create case
  v
[OTHER] WP-31 RCM Handoff
  |
  v
Claim Submission -> Payer -> Reconciliation / Denial
  |
  v
[MY] WP-177 Signed Note Presentation / Audit
```

---

# 4. AWS AI / System Flow

```text
Frontend / Clinician
      |
      v
NestJS Backend on Amazon ECS
      |
      v
Amazon Transcribe
      |
      +--> Arabic / English transcript
      +--> timestamps
      +--> speaker labels
      |
      v
NestJS processing layer
      |
      v
De-identification / tokenization
      |
      v
Amazon Bedrock
      |
      +--> medical facts / context
      +--> SOAP draft (WP-29)
      |
      +--> [OTHER WP-30]
           ICD-10/CPT candidate search
           PostgreSQL + pgvector
              |
              v
           Bedrock reasoning
              |
              v
           Best code + confidence + evidence
              |
              v
           Doctor approve / reject
```

**Important:** ICD-10/CPT candidate search and final code selection remain **WP-30 / other-team scope**.

# 5. WP-167 — Patient Check-in & Visit Creation

## Purpose
Create the `Visit` at patient arrival. Visit is the root entity before any case exists.

## Previous / Next

```text
Patient arrival -> WP-167 -> WP-168 Eligibility
```

## Trigger / API

`POST /v1/visits`

Scope: `visits:write`

## Inputs

- `patientId` OR `patient`
- `emiratesId`
- `facilityId`
- `department`
- `visitType`
- `coverageId`
- `selfPay`

Visit types:

- `SCHEDULED`
- `WALK_IN`
- `EMERGENCY`
- `REFERRAL`

## Core Rules

- Validate Emirates ID structure/check digit.
- Create one visit for patient + department + day.
- `Idempotency-Key` is honored.
- Normal insured visit initially has `eligibilityState = PENDING`.
- Creating visit automatically triggers WP-168.
- `PENDING` is **not** permission to proceed.
- `caseId` remains null until WP-171 signature.

Eligibility key:

```text
(patient, coverage, department, date)
```

Different department = separate visit/check.

## Visit Contract

```text
id
patientId
emiratesId
facilityId
department
visitType
coverageId
eligibilityState
eligibilityId
bypass
encounterId
noteId
caseId
orderIds
checkedInAt
checkedInBy
closedAt
```

Eligibility values:

```text
ELIGIBLE
NOT_ELIGIBLE
AMBIGUOUS
PENDING
BYPASSED
```

## Events

`visit.registered`

Then WP-168 emits eligibility event.

## Errors

- malformed Emirates ID -> `422 INVALID_CODE`
- missing coverage without self-pay -> `422 DOMAIN_RULE_VIOLATION`

## Technical Implementation

```text
NestJS on ECS
  -> RDS PostgreSQL
  -> WP-168 eligibility integration
```

## Ownership Handoff

**MY:** visit creation, validation, persistence, automatic WP-168 trigger.  
**OTHER:** eligibility logic and payer verification.

---

# 6. WP-169 — Emergency Bypass

## Purpose
Allow emergency care to proceed without waiting for eligibility while creating an auditable retrospective obligation.

## Previous / Next

```text
WP-168 unresolved/blocked + EMERGENCY
  -> WP-169 BYPASSED
  -> clinical flow
  -> retrospective eligibility reconciliation
```

## API

`POST /v1/visits/{visitId}/eligibility/bypass`

Scope: `eligibility:bypass`

## Inputs

- `justification` — required
- `authorizedBy` — clinician
- Visit must be `EMERGENCY`

## Rules

- Non-emergency bypass is forbidden.
- Empty justification is forbidden.
- Set eligibility outcome to `BYPASSED`.
- Record actor + reason + timestamp.
- Add visit to unreconciled-bypass queue.
- Clinical care may proceed.
- Later reconciliation remains mandatory.
- Retrospective `NOT_ELIGIBLE` does **not** invalidate clinical care.

## Events

```text
eligibility.bypassed
bypass.reconciled
```

`eligibility.bypassed` data:

```text
visitId
eligibilityId
authorizedBy
justification
```

## Errors

- non-emergency -> `422 DOMAIN_RULE_VIOLATION`
- missing justification -> `422 DOMAIN_RULE_VIOLATION`
- reconciliation dependency unavailable -> `503 DEPENDENCY_UNAVAILABLE`

## Technical Implementation

```text
NestJS on ECS
 -> RDS PostgreSQL
 -> eligibility/reconciliation integration
```

## Ownership

**MY:** bypass action, validation, audit, BYPASSED state integration.  
**OTHER:** actual eligibility verification / payer response / financial resolution.

---

# 7. WP-176 — Prior Signed Notes / Continuity

## Purpose
Show prior **signed** consultation notes before the clinician documents the new visit.

## Flow

```text
ELIGIBLE/BYPASSED
 -> WP-176 prior signed notes
 -> WP-28 current encounter
```

## API

`GET /v1/patients/{patientId}/notes`

Scope: `notes:read`

Filters:

```text
department
before
after
excludeVisitId
summary=true
```

## Rules

- Return only `SIGNED` consultation notes.
- Never return drafts.
- Show newest first.
- Support summary + full-note expansion.
- Every read is audited.
- Prior notes may span visits/departments/clinicians.

## Output

Summary may include:

- chief complaint
- assessment
- examination
- ordered services

## Security

- tenant-scoped
- clinical PHI
- lookup uses hashed Emirates ID per SOW
- access log records caller + patient + returned notes

## Important Boundary

Automatic injection of prior notes into Bedrock prompts:

> **Not specified in the official Medexa documents.**

Do not add without approved requirement.

## Technical Implementation

```text
NestJS on ECS
 -> RDS PostgreSQL / approved clinical store
 -> audit
```

## Ownership

**MY:** signed-note retrieval, filtering, audit integration.  
**OTHER:** note authoring/signature/addenda.

---

# 8. WP-28 — Ambient Listening / Live Transcription

## Purpose
Capture live clinician-patient audio and produce a timestamped transcript tied to the encounter.

## Flow

```text
WP-176
 -> WP-28 audio/transcript
 -> WP-29 SOAP generation
```

## APIs

### Start

`POST /v1/encounters/{id}/scribe/sessions`

Scope: `encounters:write`

Response:

```text
sessionId
streamUrl
streamToken
expiresAt
locale
```

### Complete

`POST /v1/scribe/sessions/{sessionId}/complete`

Response: `202 OperationStatus`

### Read

`GET /v1/scribe/sessions/{sessionId}`

## ScribeSession

```text
id
encounterId
status
locale
transcript
soapNote
suggestedDiagnoses
suggestedServiceLines
aiProvenance
```

Status:

```text
RECORDING -> PROCESSING -> READY
                       \-> FAILED
```

Transcript segments:

```text
startMs
endMs
speaker
text
```

## AWS Technical Decision

Use **Amazon Transcribe** in `us-east-1`.

Languages:

- Arabic (`ar-AE` / `ar-SA` provider mapping)
- English (`en-US` default unless configured otherwise)

Canonical Medexa API continues to expose `en` / `ar`.

Use speaker diarization.

Provider labels such as:

```text
spk_0
spk_1
```

must map into transcript `speaker`.

**Do not assume speaker role automatically** (`spk_0` is not automatically doctor).

### Verify before production

- exact Arabic streaming support
- English streaming support
- speaker diarization for selected language mode
- latency/accuracy on medical audio
- audio format/sample-rate requirements
- service quotas
- selected feature combination in `us-east-1`

## Storage

- RDS PostgreSQL stores approved relational/session/transcript metadata.
- Audio-retention storage implementation is **not defined in this simplified current flow**.
- Tenant policy still decides whether audio is retained or discarded after transcription.

## Processing

```text
NestJS on ECS
 -> Amazon Transcribe
 -> transcript normalization in NestJS
 -> de-identification
 -> WP-29
```

## Events

```text
scribe.note.generated
scribe.failed
```

## Errors

- encounter already attested -> `422 DOMAIN_RULE_VIOLATION`
- another scribe session already open -> `422 DOMAIN_RULE_VIOLATION`
- processing failure -> `FAILED` + `scribe.failed`

## Critical Billing Rule

```text
Ambient recording duration != treatment duration
```

Never derive WP-172 treatment minutes/units from audio duration.

## Security

- audio/transcript = PHI
- encryption at rest/in transit
- de-identify before Bedrock
- no raw PHI in logs

## Ownership

**MY:** scribe lifecycle, Transcribe integration, transcript capture, storage/handoff.  
**OTHER:** WP-30 coding, service-time measurement, consultation note, signature, case.

---

# 9. WP-29 — SOAP Generation & Clinician Review

## Purpose
Convert the WP-28 transcript into a structured SOAP draft and allow clinician review/edit.

## Flow

```text
WP-28 transcript
 -> de-identification
 -> Amazon Bedrock
 -> SOAP draft
 -> clinician review/edit
 -> WP-170
```

## Trigger

`POST /v1/scribe/sessions/{sessionId}/complete`

Then read through:

`GET /v1/scribe/sessions/{sessionId}`

## SOAP Contract

```text
subjective
objective
assessment
plan
```

## AWS Technical Decision

Use Amazon Bedrock in `us-east-1` for:

- medical fact/context extraction
- SOAP generation

Official SOW specifies Claude Sonnet.

Exact Bedrock model ID/inference profile must be deployment configuration.

**Verify exact Sonnet model/inference availability in us-east-1 before release.**

## Processing

```text
Transcript
 -> NestJS normalization
 -> de-identification/tokenization
 -> Amazon Bedrock medical facts/context
 -> Amazon Bedrock SOAP
 -> persist in PostgreSQL
 -> clinician review/edit
 -> WP-170 handoff
```

If no official standalone `MedicalFacts` schema exists, keep extraction transient/internal.

Do not invent a new clinical source of truth.

## Human-in-the-Loop

```text
Model drafts
Clinician reviews/edits/confirms
```

AI must not auto-post final clinical/billable data.

Unsupported facts must not be invented.

## AI Provenance

Use shared `ai_invocation` infrastructure:

- model/version
- prompt-template version
- prompt/completion hashes
- retrieved ids
- guardrail verdict
- token counts
- latency
- cost
- tenant/task/correlation id

No raw PHI in AI logs.

## Downstream Coding Branch — OTHER TEAM

```text
Medical facts/context
 -> RDS PostgreSQL + pgvector
 -> ICD-10/CPT candidates
 -> Bedrock reasoning
 -> best code + confidence + evidence
 -> doctor approve/reject
```

This belongs to **WP-30 / other team**.

pgvector retrieves candidates; it is not authoritative.

## SOAP vs Consultation Note

```text
WP-29 SOAP = draft/progress structure
WP-170 Consultation Note = legal clinical record
```

Do not combine them.

## Errors

Processing failure -> `scribe.failed` / async failure.

A dedicated SOAP rejected-status enum is:

> **Not specified in the official Medexa documents.**

## Ownership

**MY:** transcript -> SOAP, Bedrock integration, review/edit persistence, WP-170 handoff.  
**OTHER:** final consultation note, coding, signature, case.

---

# 10. WP-177 — Signed Consultation Note Presentation / Export

## Purpose
Present a **signed** Consultation Note for payer audit, patient copy, or authorized record release.

## Flow

```text
WP-170 note [OTHER]
 -> WP-171 signature [OTHER]
 -> WP-177 export [MY]
 -> Document Room [OTHER]
```

## API

`GET /v1/notes/{noteId}/export`

Scope: `notes:read`

Formats:

```text
application/json
application/fhir+json
```

No direct PDF/download endpoint.

## Required Export Content

- five consultation-note sections
- signature
- clinician licence
- signed timestamp
- addenda in chronological order
- ordered services
- authorization numbers
- measured spans

## Rules

- Note must be `SIGNED`.
- Draft export -> reject.
- Never mutate signed note.
- Register export in Document Room.
- Return `renderedDocumentId`.
- Render via existing Document Room.
- No raw bytes.
- No presigned download URL.
- Access must be audited.
- Render should remain legible in greyscale.

## Technical Implementation

```text
NestJS on ECS
 -> signed-note/service data
 -> Document Room registration
```

Exact Document Room storage/rendering internals remain other-team scope and are not part of this simplified architecture flow.

## Error

Draft note:

`422 DOMAIN_RULE_VIOLATION`

Platform access errors:

- insufficient scope -> 403
- cross-tenant -> 404

## Ownership

**MY:** export composition, signed-only enforcement, Document Room handoff, audit integration.  
**OTHER:** note creation/signature/addenda/service-order data/Document Room renderer.

---

# 11. Cross-Team Handoffs

| From | To | Contract |
|---|---|---|
| WP-167 MY | WP-168 OTHER | Visit + patient/coverage/department/facility context |
| WP-168 OTHER | WP-169 MY | Visit + eligibility state for emergency exception |
| WP-176 MY | WP-28 MY | Prior signed-note context shown before current documentation |
| WP-28 MY | WP-29 MY | completed timestamped transcript + session/encounter/locale |
| WP-29 MY | WP-170 OTHER | reviewed SOAP draft |
| WP-170/171 OTHER | WP-177 MY | signed ConsultationNote |
| WP-177 MY | Document Room OTHER | structured export + renderedDocumentId |

---

# 12. Core Data Contracts

## Visit — WP-167

```text
id
patientId
emiratesId
facilityId
department
visitType
coverageId
eligibilityState
eligibilityId
bypass
encounterId
noteId
caseId
orderIds
checkedInAt
checkedInBy
closedAt
```

## EligibilityResult — OTHER

```text
id
visitId
department
caseId?
outcome
payerStatedReason
bypass
checks
coverageInForce
network
authRequired
referralRequired
readinessScore
```

## BypassRecord — WP-169

```text
justification
authorizedBy
bypassedAt
reconciledOutcome
```

## ScribeSession — WP-28/29

```text
id
encounterId
status
locale
transcript
soapNote
suggestedDiagnoses
suggestedServiceLines
aiProvenance
```

## ConsultationNote — OTHER, consumed by WP-176/177

```text
id
visitId
encounterId
caseId
noteKind
parentNoteId
status
chiefComplaint
hpi
histories
physicalExamination
mdm
plan
orders
signature
addendumIds
```

Status:

```text
DRAFT
SIGNED
```

No `AMENDED`; addendum is a new note.

---

# 13. AWS Data / Service Map

| Data / Capability | Current Technical Service |
|---|---|
| Backend / APIs | NestJS on Amazon ECS |
| Visit / bypass / workflow data | RDS PostgreSQL |
| Scribe session metadata | RDS PostgreSQL |
| Transcript metadata/content where persisted relationally | RDS PostgreSQL |
| SOAP metadata/content | RDS PostgreSQL |
| ICD-10/CPT dictionaries | RDS PostgreSQL |
| ICD-10/CPT semantic vectors | pgvector |
| Speech-to-Text | Amazon Transcribe |
| Medical facts / SOAP | Amazon Bedrock |
| Coding reasoning | Amazon Bedrock — OTHER TEAM |

Current flow:

```text
NestJS on ECS
   ↓
Amazon Transcribe
   ↓
Amazon Bedrock
   ↓
PostgreSQL / pgvector
```

All technical resources in this implementation are designed for:

```text
us-east-1
```

# 14. API Inventory

## MY TEAM

```text
POST /v1/visits
POST /v1/visits/{visitId}/eligibility/bypass
GET  /v1/patients/{patientId}/notes
POST /v1/encounters/{id}/scribe/sessions
POST /v1/scribe/sessions/{sessionId}/complete
GET  /v1/scribe/sessions/{sessionId}
GET  /v1/notes/{noteId}/export
```

## Shared / Other Team — integration only

```text
POST /v1/visits/{visitId}/eligibility
POST /v1/visits/{visitId}/eligibility/resolve
POST /v1/visits/{visitId}/eligibility/reconcile

POST /v1/visits/{visitId}/note
PATCH /v1/notes/{noteId}
POST /v1/notes/{noteId}/sign
POST /v1/notes/{noteId}/addendum

service-order APIs
documentation-query APIs
case/submission APIs
Document Room render APIs
```

Do not reimplement other-team APIs.

---

# 15. Events

## MY / shared relevant

```text
visit.registered
eligibility.bypassed
bypass.reconciled
scribe.note.generated
scribe.failed
```

## Other-team events consumed downstream

```text
eligibility.passed
eligibility.failed
eligibility.ambiguous
eligibility.pending
note.signed
note.addended
case.created
```

Preserve official event names/contracts where defined. Event transport mechanism is not fixed by this simplified flow.

---

# 16. Security / PHI / Audit

## Required

- tenant/RBAC enforcement
- API scopes
- encryption at rest
- TLS in transit
- encrypted RDS PostgreSQL
- IAM least privilege
- de-identify before Bedrock
- no raw PHI in NestJS/ECS/application/model logs
- audit consequential actions
- signed-note immutability
- no uncontrolled clinical-document download path

## Audit by WP

| WP | Audit |
|---|---|
| WP-167 | checked-in user + time |
| WP-169 | actor + justification + timestamp |
| WP-176 | caller + patient + notes returned |
| WP-28 | session / transcript processing provenance |
| WP-29 | AI invocation + clinician review |
| WP-177 | user + note + export/view time |

## Region Conflict

Official documents: UAE / `me-central-1` PHI residency.  
Technical implementation: `us-east-1`.

Keep both explicit.

---

# 17. Key Error / Edge-Case Matrix

| WP | Scenario | Required Behavior |
|---|---|---|
| 167 | bad Emirates ID | 422 INVALID_CODE |
| 167 | no coverage and not self-pay | 422 DOMAIN_RULE_VIOLATION |
| 167 | PENDING eligibility | do not proceed |
| 167 | duplicate check-in | idempotently return existing visit |
| 169 | non-emergency bypass | reject |
| 169 | empty reason | reject |
| 169 | valid emergency | BYPASSED + audit |
| 169 | later NOT_ELIGIBLE | preserve care; financial resolution downstream |
| 176 | draft note | exclude |
| 176 | no history | empty result, no invented failure |
| 28 | already attested | reject |
| 28 | session already open | reject |
| 28 | STT failure | FAILED + scribe.failed |
| 29 | AI failure | scribe.failed / async failure |
| 29 | unsupported fact | do not invent |
| 177 | draft note | reject 422 |
| 177 | unauthorized | 403 |
| 177 | cross-tenant | 404 |
| 177 | direct download request | Document Room render only |

---

# 18. Mandatory Integration Tests

1. **Normal patient**
   - WP-167 -> WP-168 ELIGIBLE -> WP-176 -> WP-28 -> WP-29 -> WP-170 handoff.

2. **Eligibility Pending**
   - Visit remains blocked; no normal clinical progression.

3. **Emergency**
   - WP-169 requires emergency + justification, records BYPASSED, later reconciliation.

4. **Prior notes**
   - Signed only, newest first, access audited.

5. **English Ambient**
   - Transcribe -> timestamped transcript -> READY.

6. **Arabic Ambient**
   - Transcribe -> timestamped transcript -> READY.

7. **Speaker diarization**
   - provider speaker labels populate transcript speaker field; do not invent doctor/patient mapping.

8. **STT failure**
   - session FAILED + scribe.failed.

9. **SOAP**
   - de-identify -> Bedrock -> S/O/A/P -> clinician can edit.

10. **SOAP handoff**
    - WP-29 stops at reviewed SOAP; no WP-170 implementation duplicated.

11. **Recording vs treatment time**
    - verify audio duration never populates WP-172 units/minutes.

12. **WP-177**
    - signed note exports required content via Document Room; draft is rejected.

13. **Cross-tenant**
    - resources not visible.

14. **WP-167 idempotency**
    - repeated check-in does not duplicate visit.

---

# 19. Critical Conflicts / Decisions

## 19.1 Region

Official:

```text
me-central-1 / UAE PHI residency
```

Technical decision:

```text
us-east-1
```

Do not conflate.

## 19.2 STT

Official LLD originally left provider open.

Technical decision:

```text
Amazon Transcribe
```

Still verify selected Arabic/English + diarization features before production.

## 19.3 Backend Compute

Current technical implementation:

```text
NestJS on Amazon ECS
```

No Lambda-based processing is used in this flow.

API/domain contracts remain unchanged.

## 19.4 Database

Official design discusses Aurora PostgreSQL.

Technical implementation decision:

```text
RDS PostgreSQL + pgvector
```

Do not infer new domain fields from this infrastructure decision.

## 19.5 SOAP vs Consultation Note

```text
WP-29 SOAP != WP-170 Consultation Note
```

WP-29 clinician review is not WP-171 legal signature.

## 19.6 Ambient Time vs Treatment Time

```text
audio duration != billable service duration
```

## 19.7 WP-177 PDF

Official later API/Document Room invariant:

```text
no direct PDF/download bytes
```

Use structured export + protected renderer.

---

# 20. Cursor Guardrails

Before coding:

- [ ] Change belongs to WP-167, 169, 176, 28, 29, or 177.
- [ ] Do not implement another team's WP.
- [ ] Use official API paths and domain contracts.
- [ ] Keep visit-first / case-later.
- [ ] Only ELIGIBLE or BYPASSED may progress.
- [ ] Emergency bypass requires justification.
- [ ] Prior history = signed notes only.
- [ ] Use Amazon Transcribe for WP-28.
- [ ] Verify Arabic/English + speaker diarization.
- [ ] Do not map speaker labels automatically to doctor/patient.
- [ ] Use Bedrock for WP-29 medical context/SOAP.
- [ ] Keep SOAP separate from Consultation Note.
- [ ] Do not move ICD/CPT code selection into WP-29.
- [ ] Use PostgreSQL + pgvector for approved relational/code-retrieval needs.
- [ ] Never infer treatment time from Ambient audio.
- [ ] WP-177 operates only on signed note.
- [ ] Use Document Room; no new download path.
- [ ] Preserve PHI/RBAC/audit requirements.
- [ ] Keep `us-east-1` technical decision explicit.
- [ ] Use NestJS on ECS as the backend/runtime.
- [ ] Do not introduce Lambda into this flow.
- [ ] Keep official `me-central-1` conflict explicit.
- [ ] If detail is unsupported, say `Not specified in the official Medexa documents.`

---

# 21. Compact Architecture Diagram

```text
                       AWS us-east-1
                            |
                            v
                  NestJS Backend on ECS
                            |
          +-----------------+------------------+
          |                 |                  |
          v                 v                  v
     WP-167/169/176   Amazon Transcribe   RDS PostgreSQL
                          WP-28          Visit / metadata
                            |
                            v
                 Transcript + speakers
                            |
                            v
                NestJS normalization
                            |
                            v
                  De-identification
                            |
                            v
                    Amazon Bedrock
                            |
                  +---------+---------+
                  |                   |
                  v                   v
           WP-29 SOAP           WP-30 Coding
             MY TEAM            OTHER TEAM
                  |                   |
                  v             PostgreSQL
           Doctor Review          + pgvector
                  |                   |
                  v                   v
            WP-170 OTHER            Bedrock
                                      |
                                      v
                         Code + confidence + evidence
                                      |
                                      v
                           Doctor approve / reject

WP-177:
Signed Note -> NestJS on ECS -> Document Room -> Audited View
```

# 22. Final Team Boundary

```text
MY TEAM:
WP-167 -> WP-169 exception -> WP-176 -> WP-28 -> WP-29
                                             |
                                             v
                                      WP-170 OTHER

OTHER TEAM:
WP-168 / WP-170–175 / WP-30 / WP-31 / RCM

MY TEAM RE-ENTERS:
WP-177 consumes signed note and presents it through Document Room.
```

**Do not expand beyond this ownership without an explicit scope change.**
