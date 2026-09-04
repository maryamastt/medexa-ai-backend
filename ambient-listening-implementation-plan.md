# Ambient Listening Layer — Implementation Plan

> **Source of truth:** Medexa HLD (`Medexa-HLD4.pdf`), SOW (`Medexa-SOW-Final4.pdf`), LLD (`Medexa-LLD.pdf`), API Specification (`Medexa-API-Specification.pdf`).  
> **Authoritative correction:** LLD **Group R** supersedes older WP-28–31 text where they conflict (visit-first workflow; case created at consultation-note signature per WP-171, not encounter attestation per legacy WP-31).  
> **Target codebase:** `medexa-ai-backend` — NestJS modular monolith; Prisma (ambient, encounters, notes, orders) + TypeORM (check-in/eligibility).  
> **Generated:** 2026-09-02.

---

# SECTION 1: Official Work Package Implementation Plan

WPs appear below in the requested document order. **Logical build order** (dependency-safe sequence) is at the end of this file and differs from this listing order.

---

## WP-28 — Ambient Scribe — live encounter transcription capture

### 1. WP number and title
**WP-28 — Ambient Scribe — live encounter transcription capture** (exact LLD/SOW title).

### 2. Objective
Capture a consented live English or Arabic clinician–patient encounter as a patient- and encounter-bound, timestamped transcript. Audio and transcript remain PHI inside the UAE region (`me-central-1`). The transcript is the raw source for SOAP generation (WP-29), coding suggestions (WP-30), and downstream billing-assistance steps.

### 3. Dependencies

| Dependency | Why required |
|------------|--------------|
| **WP-167** | Visit/check-in container must exist. |
| **WP-168** *(not in Section 1 list; prerequisite)* | Visit eligibility must be `Eligible` or `Bypassed` before clinical capture. |
| **WP-169** | Permits `Bypassed` path for emergency visits. |
| **WP-24 / encounter APIs** | `encounterId` required to bind session. |
| **WP-161** *(Supplementary)* | Consent before recording/processing. |
| Authenticated clinician + selected clinician context | SOW dependency. |

### 4. Data model / DB tables

Exact transcript/audio/session schema is **[NOT SPECIFIED IN DOCS]** at field level. LLD/SOW and current scaffold imply:

| Table | Key fields | Relationships / constraints |
|-------|------------|------------------------------|
| **`scribe_session`** | `id`, `tenant_id`, `encounter_id`, `patient_id`, `clinician_id`, `session_type`, `status`, `stream_token`, `stream_expires_at`, `audio_bucket_key`, `audio_duration_seconds`, `transcript_raw`, `transcript_cleaned`, timestamps, audit cols | FK → `tenant`, `encounter`, `patient`. Indexes on `(tenant_id, encounter_id)`, `(tenant_id, status)`. |
| **`encounter`** | `id`, `tenant_id`, `patient_id`, `visit_id`, `attested_at`, … | Session bound to open (non-attested) encounter. |
| **`visit`** | `eligibility_state`, `eligibility_reference` | Gate before session start. |

**API read model (not necessarily physical columns yet):** `locale`, timestamped segments `{ startMs, endMs, speaker, text }`, retention disposition — **[NOT SPECIFIED IN DOCS]** as DB columns; required by API behavior.

| Field / artifact | Status in docs |
|------------------|----------------|
| Segment storage | **[NOT SPECIFIED IN DOCS]** |
| Consent reference on session | **[NOT SPECIFIED IN DOCS]** (WP-161 linkage) |
| `model_invocation_log` | Used downstream (WP-29), not STT |

### 5. AWS / infrastructure

| Service | Justification in docs |
|---------|----------------------|
| In-region **speech-to-text** | LLD/SOW: stream EN/AR audio to STT in region. **Provider NOT SPECIFIED.** |
| **Amazon S3** + **SSE-KMS** | Audio retention; configurable retain/delete. |
| **AWS KMS** | PHI encryption for audio and stored transcript. |
| **Amazon Cognito**, **API Gateway**, **ALB**, **ECS Fargate** | Authenticated session APIs (LLD platform stack). |
| **Amazon EventBridge** | Completion/failure events (`scribe.note.generated`, `scribe.failed` per API spec). |
| **Amazon Bedrock** | **Must NOT** be assigned to transcription — docs name Bedrock for SOAP/coding, not STT. |

**[INFERRED — confirm]:** `TranscribeService` / Amazon Transcribe in `me-central-1` when provider is chosen.

### 6. API endpoints

| Method | Path | Scope | Request / response summary |
|--------|------|-------|---------------------------|
| `POST` | `/v1/encounters/{encounterId}/scribe/sessions` | `encounters:write` | **201** `{ sessionId, streamUrl, streamToken, expiresAt, locale }`. Rejects attested encounter and concurrent open session. **Request body [NOT SPECIFIED IN DOCS].** |
| Stream | `streamUrl` | — | Frame format, reconnect, token refresh — **[NOT SPECIFIED IN DOCS]**. |
| `POST` | `/v1/scribe/sessions/{sessionId}/complete` | `encounters:write` | **202** `OperationStatus`. Triggers downstream note generation. **Body [NOT SPECIFIED IN DOCS].** |
| `GET` | `/v1/scribe/sessions/{sessionId}` | `encounters:read` | Shared read model: status `RECORDING \| PROCESSING \| READY \| FAILED`, locale, segments, SOAP draft, coding suggestions, `aiProvenance`. |

Supporting (not WP-28-only): `POST /v1/encounters` creates encounter container.

### 7. Business rules / validation

- Visit eligibility must be **`Eligible` or `Bypassed`** before session creation (Group R / HLD gate).
- Verify clinician, patient, and encounter association; reject cross-tenant access.
- **WP-161 consent** required before recording or processing.
- **One open session per encounter**; reject if `encounter.attestedAt` set.
- Support **EN/AR** (`locale: en|ar`); retain timestamps and speaker attribution in API read model.
- Audio and transcript remain in **`me-central-1`**; encrypt at rest.
- **De-identify transcript** before any downstream Bedrock/model call (HLD §7).
- Retain or delete audio per configuration; record disposition — duration/default **[NOT SPECIFIED IN DOCS]**.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]** — no ambient Django implementation or model mapping found. Eligibility tables are Django-compatible (TypeORM migrations) but scribe is Nest-native.

### 9. NestJS / Prisma implementation notes

| Component | Path / symbol | Notes |
|-----------|---------------|-------|
| Module | `AmbientListeningModule` | Imports `PrismaModule`, `StorageModule`, `BedrockModule`, `DeidentificationModule`. |
| Service | `TranscriptionService` | `initializeStreamingSession`, `receiveAudioChunk`, `finalizeTranscription`. |
| Controller | `ScribeSessionController` | Align to **201** + spec response shape; add `@RequirePermission`. |
| Guards | `scribe-session-guards.ts` | Attested encounter, eligibility, concurrent session, consent reference. |
| Audio | `ScribeAudioService` | S3 upload path for chunks. |
| STT | `TranscribeService` | `[INFERRED — confirm]` adapter; stub acceptable until provider selected. |
| Prisma | `ScribeSession` model | Forward-only migration if table missing on target DB. |
| Config | `STT_STREAM_URL`, `API_PUBLIC_BASE_URL`, S3/KMS env | From `.env.example`. |

**Do not** persist plaintext PHI because a field is named `bodyEnc` (LLD guidance applies to note sections).

### 10. Open questions / unresolved decisions

- **STT provider selection** and verified **`me-central-1` availability** (LLD open item before WP-28 build).
- Complete **session/transcript/segment schema** and API request bodies.
- **Streaming protocol** (frames, reconnect, backpressure, pause/resume, token refresh).
- **Consent linkage** field/API (WP-161 categories from compliance).
- **Audio retention duration** and retain-vs-delete default; deletion proof.
- **Diarization** accuracy/representation; quantitative latency/accuracy targets — **[NOT SPECIFIED IN DOCS]**.

### 11. Acceptance criteria

- A **consented EN/AR** session produces a correctly bound, timestamped transcript tied to patient and encounter.
- **Blocked eligibility**, **attested encounter**, or **second open session** is rejected with documented error codes.
- Regional **processing/encryption** and retention behavior are evidenced (S3 SSE-KMS, in-region STT path).
- Stream interruption and STT failure produce **recoverable, auditable** states (`FAILED` / retry path).
- Transcript is **de-identified** before any downstream AI invocation.
- Encounter type (`OUTPATIENT` / `INPATIENT`) recorded and controls routing (SOW).

---

## WP-29 — Ambient Scribe — SOAP note generation & clinician review

### 1. WP number and title
**WP-29 — Ambient Scribe — SOAP note generation & clinician review**.

### 2. Objective
Generate an editable, structured **SOAP** draft from the de-identified transcript, re-identify only inside the trust boundary, and require clinician review and correction. The SOAP note remains **advisory/progress documentation** and is **not** the five-section payer-auditable consultation note (WP-170).

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-28** | Completed transcript (or stub path for foundation). |
| **Bedrock** regional + de-identification controls | SOW/HLD. |
| **WP-27** terminology | Referenced for downstream coding context. |

### 4. Data model / DB tables

| Table | Key fields | Notes |
|-------|------------|-------|
| **`consultation_note`** | `id`, `tenant_id`, `visit_id`, `encounter_id`, `scribe_session_id`, `note_kind`, `status`, signature cols | Current scaffold uses `note_kind: 'SOAP'` for WP-29 vs `CONSULTATION` for WP-170 — **separate by `note_kind`**. |
| **`note_section`** | `note_id`, `section`, `body_enc`, `structured`, `authored_by`, `ai_assisted` | SOAP: `SUBJECTIVE`, `OBJECTIVE`, `ASSESSMENT`, `PLAN`. `UNIQUE(note_id, section)`. |
| **`model_invocation_log`** | model, prompt version, tokens, latency, guardrail action, request ref | AI traceability (LLD Ch.7). |
| **`scribe_session`** | `transcript_cleaned` | Generation input. |

Exact SOAP persistence schema beyond above: **[NOT SPECIFIED IN DOCS]**.

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Amazon Bedrock** / **Claude Sonnet** | SOW: SOAP generation behind de-identification boundary. |
| **Bedrock Guardrails** | Input/output PHI and safety (HLD). |
| **Bedrock Gateway** (central) | LLD: centralized gateway; codebase `BedrockGateway`. |
| **KMS** | Token vault / encryption boundary. |
| **De-identification / tokenization** | HLD: tokenize before model; re-identify in trust boundary only. |

### 6. API endpoints

| Method | Path | Summary |
|--------|------|---------|
| `POST` | `/v1/scribe/sessions/{sessionId}/complete` | **202** — finalize transcription + trigger SOAP generation (combined in API spec). |
| `GET` | `/v1/scribe/sessions/{sessionId}` | Returns `soapNote` draft `{ subjective, objective, assessment, plan }`, `aiProvenance`. |
| `PUT` | `/v1/scribe/sessions/{sessionId}/soap-note` | Clinician edits — **[INFERRED — confirm]** maps to `PATCH`-style merge in official API for notes. |
| `POST` | `/v1/scribe/sessions/{sessionId}/attest` | Clinician attestation — **distinct from WP-171 consultation-note signature**. |

Events: `scribe.note.generated`, `scribe.failed`.

### 7. Business rules / validation

- Input transcript must be **de-identified** before Bedrock call; re-identify only inside trust boundary.
- Model output is **draft** until clinician review; clinician is accountable for edits.
- SOAP structure: chief complaint + **Subjective, Objective, Assessment, Plan** (SOW).
- Do **not** conflate SOAP attestation with **WP-171** legally consequential consultation-note signature.
- Log every invocation to **`model_invocation_log`** with guardrail outcome.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| `SoapGenerationService` | Tokenization → `BedrockGateway.invoke(REASONING)` → persist `ConsultationNote` + four `NoteSection` rows. |
| `DeidentificationModule` / `TokenizationService` | Pre-Bedrock boundary. |
| `scribe-session.controller.ts` | `complete()`, `updateSoap()`, `attest()`. |
| Prisma transactions | Create note linked via `scribeSessionId`. |

**Gap:** No API mapping from SOAP draft → WP-170 five-section `ConsultationNote` (see Section 2).

### 10. Open questions / unresolved decisions

- Exact **SOAP vs ConsultationNote** lifecycle and whether SOAP attestation locks anything for WP-171.
- **Prompt versioning** and structured output schema — LLD references, details **[NOT SPECIFIED IN DOCS]** in API.
- **`bodyEnc`** encryption: LLD requires envelope encryption; current scaffold may store UTF-8 bytes — align with `encryptPhi()`.

### 11. Acceptance criteria

- Transcript produces an **editable structured SOAP** draft persisted for the encounter.
- Clinician can **review, edit, and attest** SOAP draft (WP-29 scope).
- Bedrock call is **logged** with tokenization and guardrail action.
- Draft remains **advisory** relative to WP-170 consultation note (SOW separation).

---

## WP-30 — Ambient Scribe — coding & billing-intelligence suggestions

### 1. WP number and title
**WP-30 — Ambient Scribe — coding & billing-intelligence suggestions**.

### 2. Objective
Suggest **ICD-10-CM, CPT, and DDC** codes plus billing intelligence (including **claims-readiness score**) from the reviewed encounter note. Suggestions require dictionary validation, confidence, and rationale; **never auto-post** to claim.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-29** | Reviewed SOAP / clinical content. |
| **WP-27** | Terminology / dictionary validation. |
| **WP-170 / WP-171** | Clinician-confirmed codes finalized at signature (Group R). |

### 4. Data model / DB tables

| Table / concept | Fields | Notes |
|-----------------|--------|-------|
| **`diagnosis`** | encounter/case-linked ICD rows | Clinician-confirmed post-review. |
| **`service_line`** | CPT/DDC lines, units, timing fields | LLD: may mirror `service_order` timing. |
| **Draft suggestion store** | confidence, rationale, coding_system | **[NOT SPECIFIED IN DOCS]** — exact table/fields for draft suggestions. |
| **`agent_decision` / readiness** | `claims_readiness` / readiness score | SOW mentions encounter readiness score; physical field **[NOT SPECIFIED IN DOCS]**. |
| **`dict_*` terminology** | ICD/CPT/DDC validation | WP-27. |

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Amazon Bedrock** / **Claude** | SOW: coding reasoning from reviewed note. |
| **Bedrock Guardrails** | PHI/safety on model I/O. |
| **Rules Engine** | SOW: **Rules Engine decides outcomes; model explains** — not autonomous posting. |

No Step Functions required at suggestion time; claim pipeline later.

### 6. API endpoints

| Method | Path | Summary |
|--------|------|---------|
| `GET` | `/v1/scribe/sessions/{sessionId}` | Returns suggested diagnoses/service lines with **confidence** and **rationale**, `aiProvenance`. |
| `PUT` | `/v1/encounters/{encounterId}/diagnoses` | `If-Match` — clinician accepts/edits diagnoses (no “accept all” endpoint). |
| `PUT` | `/v1/encounters/{encounterId}/service-lines` | `If-Match` — clinician accepts/edits service lines. |

Complete triggered via `POST .../complete` (**202**) per API spec.

### 7. Business rules / validation

- Every suggestion: **dictionary validation**, **confidence**, **rationale** (SOW).
- Suggestions **never auto-post**; clinician confirms (HLD: no unsupervised autonomy).
- Top ICD/CPT carry **`coding_system`** (SOW).
- **No coder role** — WP-171 clinician finalizes coding at signature.
- Open **documentation query** blocks submission (WP-175 interaction).

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Status | Detail |
|--------|--------|
| **Not implemented** | `getScribeSession()` returns `codingSuggestions: null`. |
| Future module | Extend `SoapGenerationService` or new `CodingSuggestionService` post-WP-29. |
| Integration | `EncountersService` diagnosis/service-line replace endpoints (WP-24). |
| Logging | `ModelInvocationLog` + optional `AgentDecision`. |

### 10. Open questions / unresolved decisions

- Physical schema for **draft suggestions** vs direct write to `diagnosis`/`service_line`.
- **Claims-readiness score** formula and storage location.
- Interaction with **WP-171** “finalize coding at signature” — exact field freeze rules.

### 11. Acceptance criteria

- Top **ICD and CPT** (and DDC where applicable) visible with **descriptions** and **readiness score** (SOW).
- Suggestions **resolvable against dictionaries** (WP-27).
- Clinician confirmation required before codes become claim inputs.
- Rules Engine governs eligibility of codes; model does not override rules.

---

## WP-176 — Continuity of care: prior notes across clinicians

### 1. WP number and title
**WP-176 — Continuity of care: prior notes across clinicians**.

### 2. Objective
Make a patient's **prior signed consultation notes** available to the next clinician who sees them, **before new documentation begins**. Drafts must never appear in history.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-170** | Consultation note exists. |
| **WP-171** | Only **signed** notes qualify. |
| **WP-167** | Emirates ID / patient identity for cross-visit lookup. |

### 4. Data model / DB tables

| Table | Key fields | Relationships |
|-------|------------|---------------|
| **`consultation_note`** | `status` (`Signed`), `signed_at`, `visit_id`, `encounter_id` | Filter `status = Signed`; exclude drafts. |
| **`note_section`** | five mandatory sections | Summary display: complaint, assessment, examination, orders. |
| **`patient`** | `emirates_id_hash` | LLD: history keyed through **hashed Emirates ID**. |
| **`visit`** | `patient_id`, `department` | Optional department filter. |
| **`document_access_log`** | access audit | LLD references access logging; link to consultation note **[NOT SPECIFIED IN DOCS]** (`document_id` FK gap in LLD). |

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Aurora PostgreSQL** | Query signed notes by patient hash. |
| **KMS** | Decrypt `body_enc` / PHI for authorized read. |
| **Audit / CloudTrail** | Every read audited (SOW WP-154 reference). |

No Bedrock required for read path.

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `GET` | `/v1/patients/{patientId}/notes` | `notes:read` | Filters: `department`, `before`, `after`, `excludeVisitId`; `summary=true`. Newest-first **signed** summaries only. |

### 7. Business rules / validation

- **Only signed notes** in results; **drafts excluded** (SOW/HLD).
- Display **before** clinician begins new documentation (HLD ambient flow).
- History includes complaint, assessment, examination, orders (SOW).
- **Every access audited** — caller, patient, returned note IDs.
- Key lookup via **Emirates ID hash**, not plaintext (LLD).

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| New service | e.g. `ContinuityOfCareService` in encounters or notes module. |
| Prisma query | `consultationNote.findMany({ where: { patient.emiratesIdHash, status: 'SIGNED', ... }})`. |
| RBAC | `@RequirePermission('notes:read')`. |
| Audit | Insert audit event per read — align with `audit_event` schema. |

**Not in ambient-listening module today** — separate notes/encounters concern feeding ambient UX.

### 10. Open questions / unresolved decisions

- **`document_access_log`** vs `audit_event` — which store is authoritative for WP-176 reads.
- Summary field selection vs full section decrypt for panel UI.
- Cross-tenant isolation enforcement beyond RLS.

### 11. Acceptance criteria

- Prior **signed** notes appear automatically to another clinician seeing the same patient.
- **Drafts never shown**.
- No manual search required for standard continuity panel (SOW).
- **Every access** records caller, patient, and note IDs returned.

---

## WP-167 — Patient check-in & registration surface

### 1. WP number and title
**WP-167 — Patient check-in & registration surface**.

### 2. Objective
Establish the front-desk surface that opens a **visit** (not a case) with identity, payer, and department attached — the root entity for eligibility and all downstream clinical/financial work.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-32** Patient | Patient aggregate. |
| **WP-33** Coverage | Payer/member identity. |
| **WP-27** Terminology | Service context. |
| **WP-141** Payer registry | Payer reference data. |
| Group B identity/RBAC | AuthN/Z. |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`visit`** | `id`, `tenant_id`, `patient_id`, `facility_id`, `department`, `visit_type`, `emirates_id_enc`, `emirates_id_hash`, `coverage_id`, `checked_in_at`, `checked_in_by`, `eligibility_state`, `eligibility_reference`, `closed_at`, audit | FK → `patient`, `coverage`, `app_user`. Partial indexes for reception worklist (LLD). |
| **`patient`** | `emirates_id_enc`, `emirates_id_hash`, MRN | Envelope encryption + hash lookup. |
| **`coverage`** | payer, member ID | Optional; self-pay path when absent. |

Emirates ID format: **`784-YYYY-NNNNNNN-C`** with check digit (SOW/LLD).

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Aurora PostgreSQL** + **RLS** | Visit aggregate; tenant isolation. |
| **KMS** | Emirates ID envelope encryption. |
| **ECS Fargate / API Gateway** | Check-in API. |
| **Cognito** | JWT tenant context. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/visits` | `visits:write` | **201 Visit**; `eligibilityState: PENDING`; auto-triggers WP-168 unless self-pay. Body: patient/coverage/facility/department/visitType/emiratesId/selfPay. |
| `GET` | `/v1/visits` | `visits:read` | Paginated; filters include `eligibilityState`, department, open visits. |
| `GET` | `/v1/visits/{visitId}` | `visits:read` | Optional `?expand=note,orders,eligibility`. |
| `POST` | `/v1/visits/{visitId}/close` | `visits:write` | Close visit; body **[NOT SPECIFIED IN DOCS]**. |

Supporting: `POST /v1/patients/lookup`, `GET /v1/coverages`, `GET /v1/facilities`.

### 7. Business rules / validation

- **Visit is root** — not Case (Group R).
- Validate Emirates ID format and checksum; reject with specific reason.
- Same patient + department + day → **reuse visit** (idempotency).
- No coverage → declared **self-pay** (SOW); WP-168 behavior for self-pay **[NOT SPECIFIED IN DOCS]**.
- Automatically trigger **WP-168** on registration when coverage present.

### 8. Existing Django code mapping

TypeORM migrations (`1787558400000-EligibilityVisitDomain.ts`) upgrade **legacy Django eligibility/visit tables**. Visit/check-in entities in `src/modules/encounters/entities/`. No separate Django scribe mapping.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| `VisitsController`, `VisitService` | TypeORM — WP-168 department scoping. |
| `CheckInReadController`, `CheckInReadService` | Facilities, coverages, patient lookup. |
| `PatientsController` | Prisma ingest + TypeORM fallback. |
| Prisma `Visit` model | Mirrors table for encounter/scribe FK path. |

Dual-ORM: eligibility/check-in TypeORM; encounters/ambient Prisma — **enum casing** mismatch (`Eligible` vs `ELIGIBLE`) must be handled at boundaries.

### 10. Open questions / unresolved decisions

- **Self-pay visits:** eligibility state and WP-168 skip rules — SOW gap.
- `visit_type` enum: SOW Scheduled/WalkIn/Emergency vs schema also allowing **Referral** (LLD).
- Reception worklist UI contract beyond API.

### 11. Acceptance criteria

- Valid registration opens/reuses visit and **automatically triggers WP-168**.
- Malformed Emirates ID returns **specific validation reason**.
- Same patient/department/day **does not duplicate** visit.
- Reception worklist shows **eligibility state** (SOW).

---

## WP-169 — Emergency bypass & retrospective reconciliation

### 1. WP number and title
**WP-169 — Emergency bypass & retrospective reconciliation**.

### 2. Objective
Allow **emergency** visits to proceed without waiting for eligibility, while recording bypass as an explicit, attributable decision that creates a **reconciliation obligation**.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-167** | Visit with `visit_type: EMERGENCY`. |
| **WP-168** | Eligibility service to reconcile against later. |
| **WP-158** | Tamper-evident audit (SOW reference). |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`visit`** | `eligibility_state = Bypassed`, `bypass_reason`, `bypass_reconciled_at` | LLD: `CHECK (eligibility_state <> 'Bypassed' OR bypass_reason IS NOT NULL)`. |
| **`eligibility_bypass`** | justification, authorizing user, timestamp | Audit trail. |
| **`eligibility_check`** | later outcomes | Reconciliation updates visit state. |

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Aurora PostgreSQL** | Bypass + reconciliation state. |
| **EventBridge** | `eligibility.bypassed`, `bypass.reconciled` events. |
| **Audit pipeline** | WP-158 / hash-chained audit. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/visits/{visitId}/eligibility/bypass` | `eligibility:bypass` | **200** `EligibilityResult` outcome `BYPASSED` + `BypassRecord`. Requires emergency visit + justification. |
| `POST` | `/v1/visits/{visitId}/eligibility/reconcile` | `eligibility:run` | Updates bypass with reconciled outcome; body **[NOT SPECIFIED IN DOCS]**. |
| `GET` | `/v1/visits?bypassUnreconciled=true` | `visits:read` | Compliance queue. |

### 7. Business rules / validation

- **Emergency visit type only**; non-emergency bypass **rejected**.
- **Justification required**; empty justification fails.
- `Bypassed` permits encounter/scribe (with WP-28 gate treating Bypassed like Eligible).
- Later **NotEligible** → self-pay/write-off decision **without invalidating care** (SOW).
- Unreconciled bypasses remain in **queue** until closed.
- **Who chooses self-pay vs write-off** after retrospective NotEligible — **[NOT SPECIFIED IN DOCS]**.

### 8. Existing Django code mapping

`eligibility_bypass` Django-compat migration (`1787558400001-EligibilityLegacyCompatibilityFix.ts`).

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| `EligibilityService.bypass()`, `.reconcile()` | Implemented with `@RequirePermission('eligibility:bypass')`. |
| `EligibilityBypass` entity | TypeORM. |
| Ambient gate | `canProceed(BYPASSED) === true` in `scribe-session-guards`. |

### 10. Open questions / unresolved decisions

- Reconcile request body and deferred outcome assignment owner.
- Self-pay field on visit after failed reconciliation — **[NOT SPECIFIED IN DOCS]**.

### 11. Acceptance criteria

- Emergency visit **proceeds** with recorded bypass (justification, authorizer, timestamp).
- Non-emergency or empty-justification bypass **fails**.
- Queue shows every unreconciled obligation with age.
- Closure records **deferred/reconciled outcome** (SOW).

---

## WP-177 — Consultation note export & payer-audit presentation

### 1. WP number and title
**WP-177 — Consultation note export & payer-audit presentation**.

### 2. Objective
Make the signed **consultation note** presentable outside the application for payer audit or patient copy requests — served from the authoritative record, not reconstructed.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-171** | Signed immutable note. |
| **Group P Document Room** (WP-151, WP-153, WP-154) | Manifest, gated viewer, audit. |

### 4. Data model / DB tables

| Table | Role |
|-------|------|
| **`consultation_note`** + **`note_section`** | Five sections, signature metadata, addenda chain. |
| **`service_order`** | Services, authorization numbers, measured spans in export. |
| **`document` / manifest** | WP-151 registration — exact schema **[NOT SPECIFIED IN DOCS]** in ambient scope. |
| **`audit_event`** | Export attribution. |

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **S3** + **SSE-KMS** + **Object Lock** | Immutable document artifacts (HLD). |
| **Document render service** | `GET /v1/docs/{documentId}/render` — gated viewer (WP-153). |
| **KMS** | Encryption; watermarking per WP-153. |

**No direct download URL** per SOW/API — bytes served through gated render path.

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `GET` | `/v1/notes/{noteId}/export` | `notes:read` | Accept `application/json` or `application/fhir+json`. Returns structured export + `renderedDocumentId`. **422** on drafts. |
| `GET` | `/v1/docs/{documentId}/render` | `docs:read` | Greyscale-legible rendering; no pre-signed URL. |

### 7. Business rules / validation

- Export includes **five sections**, signature/licence/time, **chronological addenda**, services, **authorization numbers**, **measured spans**.
- **Drafts cannot export** (422).
- **Greyscale-legible** rendering (SOW).
- **No document bytes / download URL** in export response — viewer path only.
- **Every export attributable** in audit log.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| New `NoteExportService` | Compose export DTO from `ConsultationNote` + sections + orders. |
| FHIR mapper | Optional `application/fhir+json` — WP-26/32 mappers. |
| Integration | Documents module for render pipeline. |

Not in ambient-listening module; consumes WP-170/171 outputs.

### 10. Open questions / unresolved decisions

- **Patient copy delivery** — SOW promises patient copy but prohibits download and has no patient portal; mechanism **[NOT SPECIFIED IN DOCS]**.
- `document_access_log` vs export audit table.
- FHIR Composition mapping completeness.

### 11. Acceptance criteria

- Complete **signed** export available in JSON/FHIR form.
- **Draft refused** with 422.
- Rendering **legible in greyscale** via docs render endpoint.
- **No raw download URL**; every export **audited** (SOW).

---

## WP-170 — Consultation note: five mandatory sections

### 1. WP number and title
**WP-170 — Consultation note: five mandatory sections** (SOW: “Consultation note with five mandatory sections”).

### 2. Objective
Build the **clinical document of record** with five separately addressable sections — distinct from WP-29 SOAP progress note — as the payer-auditable consultation note fed by ambient draft where applicable.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-37 / WP-24** | Encounter/clinical models. |
| **WP-28 / WP-29** | Ambient transcript/SOAP draft as input. |
| **WP-168** | Eligibility gate on `POST /v1/visits/{visitId}/note`. |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`consultation_note`** | `note_kind: CONSULTATION`, `status`, `visit_id`, `encounter_id`, `case_id?` | One non-deleted consultation note per encounter (LLD). |
| **`note_section`** | `section` enum: **Chief complaint, HPI, Histories, Physical examination, MDM** | `UNIQUE(note_id, section)`; all five required before sign. |
| **`note_section.body_enc`** | encrypted body | MDM includes assessment, differentials, data reviewed, risk, complexity. |

Missing transcript content → mark **undocumented**, never invent (SOW/LLD).

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Bedrock** / **Claude** | Draft generation from de-identified ambient input (SOW). |
| **KMS** | Section body encryption. |
| **Bedrock Guardrails** | Model I/O. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/visits/{visitId}/note` | `notes:write` | **201 ConsultationNote** `DRAFT`; starts note + encounter. Eligibility gate. Create body **[NOT SPECIFIED IN DOCS]**. |
| `GET` | `/v1/visits/{visitId}/note` | `notes:read` | Note with addenda inline. |
| `PATCH` | `/v1/notes/{noteId}` | `notes:write` | JSON Merge Patch + `If-Match`. |

### 7. Business rules / validation

- All **five sections** separately addressable; none empty at signature (WP-171).
- **MDM** structured: assessment, differentials, reviewed data, risk, complexity.
- **SOAP ≠ ConsultationNote** — separate `note_kind` (SOW).
- Ambient draft requires **clinician completion**; gaps explicitly named.
- `POST` blocked with **`422 ELIGIBILITY_NOT_VERIFIED`** if visit not Eligible/Bypassed.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| Prisma `ConsultationNote`, `NoteSection` | Exists; ambient currently writes `note_kind: SOAP`. |
| New `ConsultationNoteService` | Five-section lifecycle distinct from `SoapGenerationService`. |
| Bridge from WP-29 | **Missing** — see Section 2 (SOAP-to-consultation-note bridge). |

Section enum values must align with LLD five-section names, not SOAP four-part enum alone.

### 10. Open questions / unresolved decisions

- API mapping from **`ScribeSession.soapNote`** → five-section note — **[NOT SPECIFIED IN DOCS]**.
- Exact MDM JSON schema in `structured` column.
- `body_enc` encryption implementation vs current UTF-8 buffer.

### 11. Acceptance criteria

- **No empty mandatory section** at sign readiness; MDM structured.
- Ambient-derived draft requires **clinician completion**.
- Missing sections **named explicitly** as undocumented (SOW).
- Consultation note remains **separate artifact** from SOAP progress note.

---

## WP-171 — Physician signature, immutability & coding finalisation

### 1. WP number and title
**WP-171 — Physician signature, immutability & coding finalisation**.

### 2. Objective
Make the attending physician's **signature** the single event that **validates completeness**, **hashes and locks** the consultation note, **finalizes coding**, and **creates the Case** — no claim assembled from un attested codes.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-170** | Complete five-section note. |
| **WP-172** | Time-based orders meet minimum duration before sign. |
| **WP-30** | Clinician-reviewed codes ready to finalize. |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`consultation_note`** | `signed_at`, `signed_by`, `signer_licence_id`, `content_hash`, `status: Signed` | LLD: signed note requires hash; **BEFORE UPDATE trigger** rejects changes to signed rows. |
| **`case`** | `visit_id`, `consultation_note_id`, `encounter_id` | Created at signature (Group R). |
| **`service_order`** | `measured_minutes`, `units` | Block sign if time-based performed order below minimum. |
| **`diagnosis` / `service_line`** | finalized codes | Frozen at signature. |

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Aurora PostgreSQL** | Immutability trigger; transactional case creation. |
| **KMS** | Content hash / signing key. |
| **Step Functions** | Claim lifecycle **after** case creation (LLD). |
| **EventBridge** | `note.signed`, `case.created`. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/notes/{noteId}/sign` | `notes:sign` (clinician only) | **201** `{ note, caseId }`. Preconditions: five sections, time minimums. Signer from token. Body **[NOT SPECIFIED IN DOCS]**. |
| `POST` | `/v1/cases/{caseId}/submission/scrub` | — | Requires signed note; rejects open queries. |
| `POST` | `/v1/cases/{caseId}/submission` | — | Same gates. |

**Conflict:** Legacy `POST /v1/encounters/{encounterId}/attest` (WP-31) also creates case — Group R/WP-171 supersedes.

### 7. Business rules / validation

- Block signature if any **mandatory section** absent/undocumented.
- Block if **time-based performed order** lacks qualifying **≥13 minutes** (WP-172 codes).
- Record clinician, **DHA licence**, timestamp, attestation statement.
- **Hash and lock** note; **no edits** after sign — corrections via WP-175 addenda only.
- **Finalize coding** at sign; **create Case** — case cannot exist without signed note (Group R).
- **No coder role** (LLD Group R correction).

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**. Claim status mapping references Django compat in `status-mapping.ts` — downstream of case creation.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| `StepFunctionsClient.startClaimLifecycle` | Post-case-creation orchestration — exists, not wired from ambient. |
| Signature service | New; DB trigger may live in migration SQL. |
| Ambient `attestSoapNote` | WP-29 only — **must not** replace WP-171 sign. |

### 10. Open questions / unresolved decisions

- **WP-31 vs WP-171** case creation — implement **WP-171 only** per Group R.
- Signature **idempotency**: API lists both `409 NOTE_ALREADY_SIGNED` and idempotent replay — semantics conflict in API spec.
- Cross-table trigger verifying `consultation_note.status` before case insert — LLD mentions but exact trigger **[NOT SPECIFIED IN DOCS]**.

### 11. Acceptance criteria

- Missing sections and **under-minimum time orders block signing**.
- Signed note **immutable** even to original signer.
- **Case exists only with signed note**; signature, licence, hash visible and **audited**.
- Claim submission blocked until signed and queries closed.

---

## WP-172 — Service order model & time-based code measurement

### 1. WP number and title
**WP-172 — Service order model & time-based code measurement**.

### 2. Objective
Model the clinician's **order** as the billable-code producer; for time-based CPT codes, require **clinician-measured duration** — never inferred from audio or appointment length.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-26 / WP-37** | Clinical/encounter models. |
| **WP-27** | `dict_cpt` terminology. |
| **WP-173** | Authorization on order before release/perform. |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`service_order`** | `code`, `visit_id`, `encounter_id`, `note_id`, `ordered_by`, `ordered_at`, `auth_requirement`, `authorization_number`, `release_state`, `is_time_based`, `started_at`, `ended_at`, `measured_minutes`, `units`, `performed_at` | FK → `visit`, `encounter`, `consultation_note`, `dict_cpt`. |
| **`dict_cpt`** | `time_unit_minutes`, `time_minimum_minutes` | LLD references; columns **[NOT SPECIFIED IN DOCS]** in original dict table definition. |

**Time-based CPT codes (exact list from LLD/SOW):**  
`97110`, `97112`, `97116`, `97140`, `97530`, `97032`, `97035`, `90901`, `95851`.

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Aurora PostgreSQL** | Order aggregate + generated `measured_minutes`. |
| **Reference data** | CPT timing thresholds in DB, not hard-coded (SOW). |

No Bedrock for duration capture.

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/visits/{visitId}/orders` | `orders:write` | **201 ServiceOrder**; sync auth requirement; default `releaseState: BLOCKED`. Body **[NOT SPECIFIED IN DOCS]** (implies `CodeableValue`). |
| `GET` | `/v1/visits/{visitId}/orders` | `orders:read` | Filters: `releaseState`, `isTimeBased`, `pendingNotification`. |
| `GET` | `/v1/orders/{orderId}` | `orders:read` | Single order. |
| `POST` | `/v1/orders/{orderId}/time` | `orders:write` | `{ startedAt, endedAt, recordedBy }` → server computes minutes/units. |
| `POST` | `/v1/orders/{orderId}/perform` | `orders:write` | Performance timestamp; gates on auth + time minimum. |

WP-173 authorization subpaths under `/v1/orders/{orderId}/authorization/*`.

### 7. Business rules / validation

- **One unit per 15 minutes**; **first unit at ≥13 measured minutes**; below 13 → `units = NULL` (non-billable), not zero.
- **Start/end recorded by performing clinician**; `ended_at > started_at`.
- Duration **must not** be inferred from audio, appointment length, encounter length, or adjacent orders (SOW/LLD).
- Thresholds live in **`dict_cpt`**, not application constants.
- Performed time-based service requires valid span before WP-171 sign.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| Prisma `ServiceOrder` | Model exists with timing fields. |
| `preauth` module | Release gate codes on orders. |
| New `ServiceOrderService` | Not in ambient-listening; encounters/orders module. |

Subsequent-unit rounding beyond first unit — **[NOT SPECIFIED IN DOCS]** (SOW gap).

### 10. Open questions / unresolved decisions

- **`dict_cpt` timing columns** — confirm migration adds `time_unit_minutes`, `time_minimum_minutes`.
- DB constraint ensuring notification before `performed_at` (WP-174 interaction).
- Request body for `POST .../orders` and `.../perform`.

### 11. Acceptance criteria

- Missing span **rejected**; **12 minutes → no unit** with stated exclusion reason.
- **13 minutes → one unit** (SOW).
- Span corrections **audited**.
- Threshold changes via reference data **without code release**.

---

## WP-174 — Patient notification before the service is performed

### 1. WP number and title
**WP-174 — Patient notification before the service is performed**.

### 2. Objective
Require that the patient is informed of payer refusal or partial approval and **estimated cost** before the service is performed; record decision to proceed self-pay, decline, or defer.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-173** | Prior-authorization state on order. |
| **WP-150** | Notifications infrastructure (SOW reference). |
| **WP-172** | Order perform gate. |

### 4. Data model / DB tables

| Table | Fields | Constraints |
|-------|--------|---------------|
| **`service_order`** | `patient_notified_at`, `patient_decision`, `release_state` | LLD: patient decision requires `patient_notified_at`; notification before `performed_at`. |
| **`notification`** | delivery record | WP-150 — schema **[NOT SPECIFIED IN DOCS]** here. |

Decisions: **`ProceedSelfPay | Decline | Deferred`** (API spec).

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **EventBridge / SNS** | `patient.notified` event. |
| **Aurora** | Order state updates. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/orders/{orderId}/notify-patient` | `orders:write` | Body: `toldAt`, `informedOf`, `estimatedPatientCostAed`, `decision`, `recordedBy`. Updates order; self-pay → `PATIENT_ACCEPTED`, decline → `DECLINED`. |

Queue: orders filter `pendingNotification=true`.

### 7. Business rules / validation

- **Notification must precede performance** — `422` if timestamp after perform (API spec).
- Denied/partial approval paths require cost disclosure and patient choice (SOW).
- Declined order **cannot be performed**.
- SOW narrative: even approved auth may require patient contact — whether **all** authorized services require notification **[NOT SPECIFIED IN DOCS]** vs denial/partial only.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| Extend order service | Validate `patientNotifiedAt` before `perform`. |
| Front-desk queue API | Filter on `releaseState` + notification pending. |

### 10. Open questions / unresolved decisions

- Notification required for **fully approved** services or only denial/partial (SOW ambiguity).
- DB-level constraint notification `< performed_at` — LLD gap.

### 11. Acceptance criteria

- Denied service **cannot proceed** before patient decision recorded.
- Post-performance notification **refused**.
- Declined order **cannot be performed**.
- Queue lists every **pending patient conversation** (SOW).

---

## WP-175 — Documentation query & addendum loop

### 1. WP number and title
**WP-175 — Documentation query & addendum loop**.

### 2. Objective
Post-signature clarification loop: reviewer raises **documentation query**; clinician responds via **signed addendum**; original note unchanged; open query **blocks billing**.

### 3. Dependencies

| Dependency | Why |
|------------|-----|
| **WP-171** | Signed immutable parent note. |
| **WP-137 / WP-150** | Notifications (SOW). |

### 4. Data model / DB tables

| Table | Key fields | Constraints |
|-------|------------|-------------|
| **`documentation_query`** | `case_id`, `note_id`, `reason`, `question`, `status`, `raised_by`, `response_note_id`, `responded_at`, `closed_at` | Partial index on non-closed → billing block (LLD). |
| **`consultation_note`** | `parent_note_id`, `note_kind: ADDENDUM` | Response must be addendum child. |

Query reasons (LLD): BRVR scrub blocker, payer `MoreInformationRequired`, reviewer finding.

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **EventBridge** | `query.raised`, `query.answered`, `query.closed`. |
| **Step Functions** | Claim workflow waits on open queries **[INFERRED — confirm]**. |
| **Notifications** | WP-150 delivery. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/cases/{caseId}/queries` | `queries:write` | **201** OPEN query; requires signed `noteId`. |
| `GET` | `/v1/cases/{caseId}/queries` | `queries:read` | Paginated; filter by status/reason. |
| `POST` | `/v1/queries/{queryId}/answer` | `queries:write` | Creates linked addendum; status `ANSWERED`. Body **[NOT SPECIFIED IN DOCS]**. |
| `POST` | `/v1/queries/{queryId}/close` | `queries:write` | `CLOSED`; only raiser or `cases:override`. |
| `POST` | `/v1/notes/{noteId}/addendum` | `notes:write` | **201** addendum; optional `queryId` link. |

### 7. Business rules / validation

- **Open query blocks** scrub and submission (`422 QUERY_OPEN`).
- Answer through **addendum**, not inline edit.
- **Signed original immutable**; addendum separately attributed and signed.
- Reviewer **cannot alter** clinician note text or codes (HLD).
- **No coder role** introduced.

### 8. Existing Django code mapping
**[NOT SPECIFIED IN DOCS]**.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| Prisma `DocumentationQuery` | Model exists; wire to case submission gates in claim-submission module. |
| `assembly-gates.ts` | `openDocumentationQueryBlockers()` pattern exists for claims. |

### 10. Open questions / unresolved decisions

- Exact raise/answer/close request schemas in API spec tables.
- Notification channels for queries — **[NOT SPECIFIED IN DOCS]**.

### 11. Acceptance criteria

- Open query **blocks** claim scrub/submission.
- Answer is **addendum**, not comment on original.
- Original and addendum retain **separate attribution**.
- Last closure **lifts block** when no other open queries (SOW).

---

## WP-31 — Encounter → claim handoff (attestation → case creation)

### 1. WP number and title
**WP-31 — Encounter → claim handoff (attestation → case creation)**.

### 2. Objective (SOW wording)
Hand the clinician-attested encounter into the main workspace as a **claim/case**, bridging Ambient Scribe to the revenue-cycle pipeline; route inpatient to inpatient module.

### 3. Dependencies (SOW)

| Dependency | Why |
|------------|-----|
| **WP-29 / WP-30** | Reviewed SOAP and coding outputs. |
| **WP-24** | Case creation patterns. |
| Inpatient stay path | Inpatient routing. |

**Group R correction:** Eligibility and case timing changed — **WP-171 signature** is the authoritative case-creation event; legacy WP-31 `READY_FOR_ELIGIBILITY` flow is **stale**.

### 4. Data model / DB tables

| Table | Role |
|-------|------|
| **`encounter`** | `attested_at`, `case_id`, diagnoses, service lines. |
| **`case`** | Claim container; SOW: outpatient `Pending` pre-auth, coherent coverage identity. |
| **`stay`** | Inpatient path. |
| **`audit_event`** | “Encounter-ingested” audit (SOW). |

LLD Group R: `case` gains `visit_id`, `consultation_note_id` NOT NULL when created at signature.

### 5. AWS / infrastructure

| Service | Justification |
|---------|---------------|
| **Step Functions** | Claim lifecycle after case creation (SOW/HLD). |
| **EventBridge** | `case.created`. |
| **ECS services** | Handoff orchestration. |

### 6. API endpoints

| Method | Path | Scope | Summary |
|--------|------|-------|---------|
| `POST` | `/v1/encounters/{encounterId}/attest` | `encounters:write` | **201** `{ caseId, encounterId, status, pipelineStartedAt }` with `If-Match` + idempotency. Body: `{ attestedBy, statement }`. Re-attest → **200** existing case. |

**Conflict:** `POST /v1/notes/{noteId}/sign` (WP-171) also creates case — **Group R: prefer WP-171 path**; WP-31 attest endpoint may remain for encounter lock without duplicating case creation.

Supporting: inpatient routing **`[NOT SPECIFIED IN DOCS]`** in API detail.

### 7. Business rules / validation

- SOW outpatient: Case with **Pre-Authorization** workflow, **Pending** review, coherent Emirates ID/member/policy, readiness-derived risk.
- SOW inpatient: creates **stay** instead of outpatient case.
- Attestation preconditions: principal diagnosis/service lines, document scan complete, encounter period closed — per API error codes.
- **Do not implement** stale `READY_FOR_ELIGIBILITY` transition (LLD Group R).

### 8. Existing Django code mapping

`claim-submission/status-mapping.ts` — mirrors Django status mapping; case assembly gates in TypeScript.

### 9. NestJS / Prisma implementation notes

| Component | Notes |
|-----------|-------|
| `EncountersService` | Blocks edits when `attestedAt` set (WP-24). |
| `StepFunctionsClient` | `startClaimLifecycle` — exists. |
| Ambient module | **No case creation** today after SOAP attest. |
| Reconciliation | Align product on **WP-171 vs WP-31** single case-creation path before implementation. |

### 10. Open questions / unresolved decisions

- **Primary conflict:** WP-31 attestation vs WP-171 signature for case creation — **unresolved in SOW text**; Group R says signature wins.
- Inpatient handoff API and stay creation — detail **[NOT SPECIFIED IN DOCS]** in API excerpt.
- Whether encounter `attest` remains as **encounter lock only** without case side-effect.

### 11. Acceptance criteria (SOW — subject to Group R reconciliation)

- Attested outpatient encounter creates **Pending pre-authorization case** with coherent identity (if WP-31 path retained).
- Inpatient creates **stay**.
- **“Encounter-ingested” audit event** recorded.
- If implementing Group R only: case created **only** via WP-171 sign with signed consultation note — WP-31 acceptance criteria superseded.

---

# SECTION 2: Additional Ambient Work (Non-WP-Mapped)

Items below are **Supplementary — not an official WP**. They do not appear as numbered work packages in Section 1 but are required by docs or codebase gaps.

---

## Consent enforcement — Supplementary — not an official WP

**What it is:** Capture and enforce recording/model-processing **consent (WP-161)** before WP-28 recording or any downstream transcript/model processing.

**Why needed:** SOW makes consent a hard dependency of WP-28; API has **no ambient consent endpoint** or session consent field. Recording without verifiable consent reference is a clinical/privacy control gap.

**Supports:** WP-28, WP-29, WP-30, and all downstream AI processing.

**Work:** Obtain compliance-defined consent categories; define consent evidence/linkage, revocation behavior, UI/API contract, audit, and tests. **Do not invent categories** before compliance supplies them. Interim: require `consentReference` on start-session API until WP-161 exists.

---

## WP-168 Eligibility at check-in — Supplementary reference (prerequisite)

**What it is:** Four-check eligibility at registration, department-scoped, visit-owned (official WP-168 — owned by another stream but **hard prerequisite** for WP-28).

**Why needed:** Only `Eligible` or `Bypassed` may open encounter/scribe; implemented in `EligibilityService` (TypeORM) but not listed in Section 1 per team split.

**Supports:** WP-28, WP-170, WP-172, WP-174, WP-31.

---

## Encounter creation and clinical gate — Supplementary — not an official WP

**What it is:** Create/manage **Encounter** container; enforce visit eligibility, attestation, and tenant boundaries before scribe, note, or order.

**Why needed:** WP-28 requires `encounterId`; ambient cannot safely session against missing, closed, attested, cross-tenant, or financially blocked encounter.

**Supports:** WP-28, WP-170, WP-172, WP-31.

**Work:** Reuse `POST /v1/encounters` (WP-24), FHIR validation (WP-26), terminology (WP-27). Define Visit→Encounter transition audit if not authoritative.

---

## Streaming client protocol and session lifecycle — Supplementary — not an official WP

**What it is:** Audio frame format, authentication, reconnect, ordering, backpressure, pause/resume/cancel, retry, token refresh, failure states for `streamUrl`.

**Why needed:** API returns `streamUrl`/token but specifies **none** of these behaviors; service has chunk stub only.

**Supports:** WP-28.

**Work:** Publish versioned protocol and threat model; implement client/server integration, observability, and failure tests after API approval.

---

## Audio retention and deletion operations — Supplementary — not an official WP

**What it is:** Configurable retain/delete for encounter audio with encryption, lifecycle, legal hold, deletion evidence, access audit.

**Why needed:** LLD permits retain or delete but defines **neither duration nor default**; code writes S3 key hint only.

**Supports:** WP-28, WP-177 audit/compliance controls.

**Work:** Obtain retention policy; S3 SSE-KMS lifecycle/Object Lock; record retention disposition on session.

---

## SOAP-to-consultation-note bridge — Supplementary — not an official WP

**What it is:** Controlled mapping from WP-29 **four-part SOAP** draft into WP-170 **five-section ConsultationNote** (chief complaint, HPI, histories, PE, MDM).

**Why needed:** Documents state ambient output feeds ConsultationNote but **define no endpoint/schema mapping**; API gap explicitly flagged in API spec review.

**Supports:** WP-29 → WP-170 → WP-171.

**Work:** Design mapping rules, partial carry-over, undocumented section marking; do not conflate `note_kind` values.

---

## Case-creation path reconciliation — Supplementary — not an official WP

**What it is:** Resolve API/SOW conflict between **WP-31 encounter attestation** and **WP-171 note signature** as sole case-creation event.

**Why needed:** Both document `case.created`; Group R and event catalogue favor **signature**; WP-31 acceptance criteria not rewritten.

**Supports:** WP-31, WP-171, entire revenue cycle.

**Work:** Product/architecture decision recorded before implementing either attest or sign side effects.

---

## De-identification and Bedrock gateway — Supplementary — not an official WP

**What it is:** Tokenization before all Bedrock calls, guardrails, `model_invocation_log`, strict in-region inference, no global routing.

**Why needed:** HLD §7 and SOW WP-07/WP-56/WP-164 cross-cutting controls for ambient AI.

**Supports:** WP-29, WP-30, WP-170 drafting.

**Work:** Verify Bedrock `me-central-1` inference profile, logging disabled or tokenized, Guardrails attached — SOW confirmation table items.

---

## Ambient-related work elsewhere in SOW (reference only)

| Reference | Description |
|-----------|-------------|
| **WP-20** | Onboarding stores Medexa scribe integration selection. |
| **WP-22** | Emirates ID coherence for scribe-originated encounters. |
| **WP-88** | Transcript as appeal evidence. |
| **WP-24–27** | Encounter ingestion, FHIR, terminology validation. |
| **WP-32–41** | Canonical FHIR resources. |
| **WP-156 / WP-164** | Agent audit and Bedrock invocation logging. |

---

# Consolidated dependency graph (logical build order)

Use this sequence for implementation and testing — **not** the Section 1 document order.

```
1.  WP-167  Patient check-in & registration (visit root)
2.  WP-168  Eligibility at check-in [prerequisite — supplementary reference]
3.  WP-169  Emergency bypass & reconciliation
4.  WP-24   Encounter container (+ WP-26/27 validation) [supplementary gate]
5.  WP-161  Consent enforcement [supplementary — before recording]
6.  WP-28   Live transcription capture
7.  WP-29   SOAP generation & clinician review
8.  WP-170  Consultation note (five sections) + SOAP→note bridge [supplementary]
9.  WP-172  Service orders & time measurement
10. WP-173  Prior-auth on orders [dependency — not in Section 1 list]
11. WP-174  Patient notification before perform
12. WP-30   Coding & billing suggestions
13. WP-171  Physician signature, immutability, coding finalization, CASE CREATION
14. WP-175  Documentation query & addendum loop
15. WP-176  Continuity of care (prior signed notes)
16. WP-177  Consultation note export & payer-audit presentation
17. WP-31   Encounter→claim handoff — RECONCILE with WP-171; do not implement stale READY_FOR_ELIGIBILITY path
```

### Dependency table (selected edges)

| WP | Must follow |
|----|-------------|
| WP-28 | WP-167, WP-168/169 (Eligible/Bypassed), WP-161 consent, encounter exists |
| WP-29 | WP-28 transcript |
| WP-30 | WP-29 reviewed content, WP-27 dictionaries |
| WP-170 | WP-28/29 draft, eligibility gate |
| WP-171 | WP-170 complete, WP-172 time minimums, WP-30 clinician-reviewed codes |
| WP-172 | WP-26/27, encounter/note context |
| WP-174 | WP-173 auth state on order |
| WP-175 | WP-171 signed note |
| WP-176 | WP-171 signed notes, WP-167 identity |
| WP-177 | WP-171 signed note, document room |
| WP-31 | WP-29/30 outputs — **conflicts with WP-171**; resolve before build |

---

*End of plan. Mark `[NOT SPECIFIED IN DOCS]` items with product/compliance before implementation. Commit this file to version control.*
