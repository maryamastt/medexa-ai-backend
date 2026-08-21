# Group H — Claim Submission Agent (`apps/claim_submission`)

**Scope:** WP-71 … WP-78. Source-restricted to the four official Medexa
documents (HLD, SOW, LLD, API Specification) — see
`MEDEXA-CLAIM-SUBMISSION-AGENT-REFERENCE.md` for the full citation map.

**Mock data / assumptions:** every mock, placeholder, or documented gap in
this agent is tracked in `MOCK-DATA-LEDGER.md` (same folder) — check it
before reporting scope to the team, and update it in the same change that
introduces or removes a mock.

## Phase status

| WP | Work Package | Status |
|---|---|---|
| WP-71 | Claim assembly from the coded encounter | **Done** |
| WP-72 | BRVR pre-submission scrub | **Done (partial rule coverage — see ledger)** |
| WP-73 | FHIR R4 → DHPO Claim.Submission XML generation | **Done (draft XSD — see ledger)** |
| WP-74 | PKI digital signing | **Done (mock signer — see ledger)** |
| WP-75 | Submission to eClaimLink/DHPO via EDCH | **Done (mock transport — see ledger)** |
| WP-76 | Acknowledgement capture | **Done (mock inbound capture — see ledger)** |
| WP-77 | Rejection / Failed-Upload handling | **Done (mock inbound capture — see ledger)** |
| WP-78 | Resubmission of corrected claims | **Done (draft-XSD `<Resubmission>` element — see ledger)** |

Every WP above has a full four-document (HLD/SOW/LLD/API Spec) completion
check in `WP-COMPLETION-LOG.md` — check it, not just the tests, before
calling a WP done.

## WP-71 — Claim Assembly

**Trigger** (LLD §6.4 p.87; LLD §12.H p.118): reviewer approves the case
(`case.status == CaseStatus.APPROVED`).

**Pipeline:**

```text
Approved case -> load source data -> Group D Claim mapper (apps.group_d)
    -> Claim(use=claim) -> WP-41 validation -> claim_submission work item
```

Implemented in `services.py`:
- `assemble_claim_submission(case, *, actor=None)` — the full WP-71 flow;
  creates/returns a `ClaimSubmission` row in `Scrubbing` status (idempotent
  while still `Scrubbing`; a `Submitted`/`Acknowledged`/`Rejected` row is
  left alone — WP-78 resubmission is separate).
- `preview_claim_submission(case)` / `build_canonical_claim(case)` — builds
  and WP-41-validates the canonical Claim without persisting anything
  (backs `GET /submission/preview`; always unsigned per WP-74).

**Upstream gates** (API Spec §5.7 p.60), checked before any row is created —
raised together as one `ClaimAssemblyBlocked(blockers: list[str])`:
- case not yet reviewer-approved,
- no service lines / no diagnoses,
- an open `DocumentationQuery` (`status=Open`) against the case — `QUERY_OPEN`,
  non-overridable,
- a service line with an unresolved documentation query
  (`service_line.doc_ready == False`) — a separate, per-line gate from the
  one above,
- an auth-required service line with no `prior_authorization_id`,
- a WP-41 canonical Claim validation failure.

**API** (`views.py` / `urls.py`, mounted at `claim/<id>/` and `case/<id>/`
per `config/api_urls.py`):
- `GET  /submission/preview/` — the generated `Claim.Submission` XML (WP-73;
  API Spec §5.7 p.62), `application/xml` by default or
  `{xml, generatedAt, dispositionFlag}` when the client sends
  `Accept: application/json`; 422 + `error` envelope if not assemblable yet.
  Works whether or not WP-71 assembly has already run for this case (renders
  off an unsaved `ClaimSubmission` if not); never persists anything itself.
  `services.preview_claim_submission(case)` (the internal canonical FHIR
  `Claim` dict, useful for debugging Group D mapping) still exists but no
  longer backs this route.
- `GET  /submission/` — current submission state (API Spec §5.7 p.62
  `Submission` schema, including `transactionReference` and `signature`
  once WP-75 has run).
- `POST /submission/` — **the real endpoint now** (API Spec §5.7 p.62):
  scrub → generate XML → sign → transmit to DHPO via EDCH (WP-71…75 in one
  call), `202 Accepted` + an `OperationStatus`-shaped body, or 422/503 +
  `error` envelope. See `views.py`'s module docstring for exactly which
  cross-cutting conventions (`If-Match`, replay-safe `Idempotency-Key`) are
  accepted but not yet fully enforced, and ledger item #9 for how this
  endpoint got here.
- `GET  /submission/scrub/` — last persisted `ScrubResult` (WP-72).
- `POST /submission/scrub/` — run the BRVR scrub against the current
  `claim_submission` (WP-72). Enforces the same `QUERY_OPEN` gate as
  `POST /submission` (API Spec §5.7 p.60 requires both).

Errors use the API Spec §3.11 envelope (`{"error": {"code", "message",
"details", "correlationId"}}`) via `apps/claim_submission/errors.py` —
scoped to this app since no other app in the codebase implements it yet
(see `MOCK-DATA-LEDGER.md` "Corrections"). DRF's own exception path
(permission/auth/not-found errors it raises itself) goes through the
platform-wide `config/exceptions.py` handler instead.

The remaining endpoints in API Spec §5.7 (`.../resubmit`, `.../attempts`)
are added as WP-75/78 land.

## WP-72 — BRVR Pre-Submission Scrub

**Trigger:** after WP-71 assembly, before WP-73 XML generation / WP-74
signing — a claim must pass scrub (no `Blocker`-severity finding) before it
can advance.

**Rule coverage (partial, by design — see `MOCK-DATA-LEDGER.md` #2):** only
three `BrvrRule` rows are seeded (`local=True`,
`apps/rules/migrations/0003_seed_mock_brvr_rules.py`), each with exactly one
matching Python check function in `apps/claim_submission/scrub.py`:

| ECL-VR id | Object.Element | Check |
|---|---|---|
| ECL-VR-017 | Diagnosis.Type | Exactly one `Diagnosis` with `type=Principal` |
| ECL-VR-014 | Claim.Gross | `gross_aed >= patient_share_aed + net_aed` |
| ECL-VR-043 | Activity.Clinician | Every service line's `clinician_id` matches the DHA license format `DHA-P-#######` |

`message` for each finding is read live from `BrvrRule.rule` (LLD §3.3.10
p.42: "the validation rule text, verbatim") and `requiredFix` is a per-check
constant — both copied verbatim from the real `Mock BRVR Error Fixtures
(WP-72).json` fixture file, not paraphrased.

The full `ECL-VR-001…194` register (`eClaimLink BRVR Release 18 Apr 2022.xlsx`)
is not imported yet — adding a real rule only means adding one row + one
check function, nothing else in the pipeline changes.

`run_scrub(submission, actor=...)`:
1. runs every check whose `BrvrRule` row exists,
2. **replaces** the submission's prior `scrub_finding` rows with the new set
   (re-scrub lifecycle is not specified by the docs — this is a documented
   assumption, see ledger),
3. sets `claim_submission.scrub_flags` to the total finding count,
4. writes one `AuditEvent` (`Claim Scrub Passed` or `Claim Scrub Blocked`),
5. returns the API Spec §5.7 `ScrubResult` shape (`passed`, `blockers`,
   `warnings`, `registerVersion`, `scrubbedAt`), with each finding cased to
   the wire format (`severity`: uppercase `BLOCKER`/`WARNING`, mapped from
   the DB's `Blocker`/`Warning` by `scrub.map_db_severity_to_api`) and
   including `value` where safe to echo (never on the clinician-license
   check — a license id identifies a specific person). `GET .../submission/
   scrub` reconstructs the same shape from persisted rows, except `value`
   is always `null` there — the LLD `scrub_finding` schema has no column for
   it, so it only ever exists on a live scrub result.

`apiStatus` (`serializers.map_db_status_to_api`) already reflects scrub
outcome: `Scrubbing` + a `Blocker` finding → `SCRUB_FAILED`; `Scrubbing` +
clean → `DRAFT`.

## WP-73 — Claim.Submission XML Generation

**Trigger:** on demand, via `GET .../submission/preview` (unsigned, no
persistence); real submission-time generation happens again inside WP-75's
`submit_claim_submission`, this time followed by signing and transmission.

Implemented in `xml_builder.py`, following the field-level mapping table in
LLD §4.3.1 p.78 column for column (each field in the code cites its source
row):

```text
claim_submission_xml(case, submission) -> str        # build
validate_claim_submission_xml(xml_text) -> list[str]  # XSD-validate, [] = valid
render_claim_submission_xml(case, submission) -> str  # both, raises on invalid
```

- `xsd/ClaimSubmission_Medexa_Draft.xsd` — a **self-authored draft**, not the
  authoritative DHA/eClaimLink schema (see ledger #6 and the file's own
  header comment). It catches structural/type mistakes now; it must be
  replaced with the real portal-provided XSD before this validates a real
  submission.
- Two numeric-enumeration open items the four docs themselves leave
  unresolved (LLD §3.9.5 p.75: "confirm the full enumeration at build") get
  narrow, explicit defaults instead of guesses: `Activity.Type` (only
  `3`=CPT / `8`=DHA-service given) and `Encounter.Type`/`StartType`/
  `EndType` (only `1`=outpatient given; `Case` is outpatient-only today).
- `Header.ReceiverID` is derived from `coverage.tpa.tpa_code` /
  `claim_submission.tpa`, falling back to the payer's own code when the
  claim isn't TPA-routed — the LLD ties `ReceiverID` to the `tpa` table
  (§3.9.4 p.75), not a literal `claim_submission` column (there isn't one).
- `Encounter.PatientID` sources from `patient.mrn` — the LLD's own mapping
  table doesn't pin an exact column for this one field, this is the closest
  fit (mirrors the "MRN-or-id" fallback `claim_mapper.py` already uses for
  the FHIR side).

`GET /submission/preview` (see above) is the only thing calling this today;
`POST /submission` will call it again once WP-75 lands, this time to sign
and transmit the result rather than just return it.

## WP-74 — PKI Digital Signing

**Trigger:** immediately after WP-73 XML rendering, at actual submission
time (not preview) — per API Spec §5.7 p.62, a preview is "always unsigned;
the signature is applied at submission."

Implemented in `signing.py`:

```text
sign_claim_submission_xml(xml_text, *, facility_license) -> Signature   # signing.py — pure, no persistence
sign_claim_submission(case) -> (xml_text, signature, submission)       # services.py — WP-73 + WP-74 in one call
```

`Signature` mirrors the API Spec §5.7 p.60 `Submission.signature` shape
exactly (`signerLicenceId`, `signedAt`, `algorithm`), plus `reference` — the
opaque value LLD §3.3.7 p.34's `eclaim_payload.signature_ref` stores
("Reference to the digital signature artefact", the same "store a pointer,
not the blob" pattern already used for `xml_s3_key`/the XML body).

- **No KMS signing key is provisioned** (SOW WP-74 p.44 explicitly flags
  "who holds the signing key" as a confirm-with-EDCH open item the four
  docs themselves leave unresolved — see ledger #7), so
  `sign_claim_submission_xml` is a **documented mock**: it hashes the XML
  (SHA-256) into a `mock-sig:...` reference instead of calling `kms:Sign`.
  `algorithm` is reported as `"MOCK-UNSIGNED-SHA256"` — deliberately
  impossible to mistake for a real KMS algorithm name.
- Deterministic by design (same XML + facility → same reference) so it's
  testable without a live KMS call; a real signer, called through the exact
  same function signature, is a drop-in replacement.
- **Persistence is out of scope here.** LLD §8.4 p.93 places "Persist [into
  `eclaim_payload`]" at the *submit* step, after sign — that's WP-75's job.
  `sign_claim_submission` returns a `Signature` value; it does not create or
  touch an `eclaim_payload` row.
- Not wired into any endpoint on its own — signing only ever happens as
  part of the full WP-75 `POST /submission` pipeline below; there's no
  dedicated public endpoint for signing alone in the spec.

## WP-75 — Submission to eClaimLink/DHPO via EDCH

**Trigger:** `POST /v1/cases/{caseId}/submission` (API Spec §5.7 p.62) —
now the real endpoint, not a dev trigger (see ledger item #9's history).

Implemented in `services.submit_claim_submission(case, *, actor=None)`,
which chains everything built so far into the LLD §8.4 p.93 "Outbound
submission flow":

```text
assemble (WP-71, idempotent) -> scrub (WP-72) -> render + sign (WP-73/74)
    -> envelope + persist eclaim_payload (WP-75) -> transmit (mock EDCH/DHPO)
    -> claim_submission.status = Submitted
```

- **`transport.py`** mocks exactly one DHPO SOAP operation —
  `UploadTransaction` (LLD §8.6 p.93) — since no live EDCH/DHPO connection
  exists in this environment (ledger #8). It always synchronously "accepts"
  and mints a fresh transaction reference; the "schema-rejected" half of
  LLD §8.4's "accepted / schema-rejected" is deliberately out of scope here
  — building a real `RejectionReport` is WP-77's job.
- **`eclaim_payload` is persisted for the first time** in this pipeline
  (`sender_id`, `receiver_id` — reusing `xml_builder.receiver_id_for_case`
  so the persisted metadata can never disagree with the XML itself —
  `payer_id`, `signature_ref` from WP-74, and `xml_s3_key`). No object
  storage (S3 or otherwise) exists anywhere in this codebase yet, so
  `xml_s3_key` is a plausibly-shaped, unique key with nothing behind it —
  a documented mock (ledger #8), not a claim that the bytes are retrievable.
- **Real idempotency guarantee, not just a header.** The spec's own
  concern — "a retried submission must never produce a duplicate claim" —
  is enforced at the domain level: a submission can only leave `Scrubbing`
  once; a second `POST` against an already-`Submitted`/`Acknowledged`/
  `Rejected` claim raises `422 INVALID_STATE_TRANSITION` rather than
  transmitting again. Full HTTP-level `Idempotency-Key` replay caching
  (§3.6 — return the *original* response on an identical retry, `409` on a
  conflicting one) and `If-Match` optimistic concurrency (§3.7) are
  accepted as headers but not enforced — no app in this codebase implements
  either convention yet; this is a documented, platform-wide gap (ledger
  "Gaps"), the same category as the error envelope was before WP-72.
- **`202 Accepted` + `OperationStatus`-shaped body** (§3.10 p.21), but
  honestly: since nothing here runs on a real queue/Step Functions, the
  pipeline executes inline and the response always reports the terminal
  `status: "SUCCEEDED"` (never `PENDING`/`RUNNING`) with `statusUrl: null`
  — there is no separate status resource to poll.
- `ClaimSubmissionSerializer` now also exposes `transactionReference`
  (derived from the `eclaim_payload` row's own id — neither
  `claim_submission` nor `eclaim_payload` has a dedicated column for this,
  checked LLD §3.3.7 p.34 directly) and `signature` (reconstructed from
  `eclaim_payload.sender_id`/`generated_at`/`signature_ref`, with
  `algorithm` filled from the mock signer's one known constant since the DB
  doesn't persist it per-payload).
- **`AuditAction.CLAIM_SIGNED`** — found missing during the retroactive
  WP-71-75 completion check against SOW §3.10 p.44's WP-74 acceptance
  criteria ("each signing event produces an AuditEvent"); the pipeline
  signed but never audited it. Fixed here: `submit_claim_submission` now
  logs `CLAIM_SIGNED` right after `sign_claim_submission_xml` succeeds. The
  standalone, non-persisting `services.sign_claim_submission` preview
  helper still does not audit — same reasoning as `preview_claim_submission_xml`
  not auditing every preview call: it can be invoked repeatedly with no
  side effects, so it isn't "a signing event" in the SOW's sense; only the
  signature that actually ships in a transmitted payload is.

## WP-76 — Acknowledgement capture (Submitted → Acknowledged)

**Trigger** (LLD §12.H p.118): "capture the upload response and any
subsequent acknowledgement" — a distinct, later inbound event from DHPO,
not the synchronous WP-75 upload-accepted response. No client-facing
endpoint exists for this anywhere in the API Specification (checked §5.7's
full operation table directly — only `scrub`/`preview`/`submission`/
`resubmit`/`attempts`), so this is implemented purely as a backend
capture function, `services.capture_acknowledgement(case, *, actor=None)`
— the same function a real EventBridge-scheduled poll or webhook handler
(LLD §8.5 p.93) would call. A client observes the result only through
`GET .../submission`'s `acknowledged_at`/`acknowledgedAt`/`apiStatus`.

- **`transport.poll_acknowledgement(transport_handle)`** mocks the
  three *inbound* DHPO operations LLD §8.5/§8.6 describe —
  `GetNewTransactions`/`SearchTransactions` (discover) +
  `DownloadTransaction` + `SetTransactionDownloaded` (download & mark) —
  behind one clean interface, matching the provided
  `Clean Acknowledgement (Triggers Acknowledged state).json` fixture
  field-for-field (`transactionReference`, `status`, `timestamp`,
  `errors: []`). It always returns a clean acknowledgement; the sibling
  `Failed-Upload Rejection (...).json` shape is WP-77's job.
- **Correlation** ("transport handle / claim ID", SOW §3.10 p.44) uses the
  submission's own `eclaim_payload.id` — the same substitution
  `get_transactionReference` already uses for the outbound side, since
  neither `claim_submission` nor `eclaim_payload` has a column for DHPO's
  own raw transaction reference (checked LLD §3.3.7 p.34-35 directly; the
  WP-75 upload's own reference is likewise never persisted, only audited).
- **Idempotent.** Calling `capture_acknowledgement` again on an
  already-`Acknowledged` claim returns it unchanged rather than erroring or
  re-auditing — matches LLD §8.1 p.92's "idempotent & auditable" principle
  and the reconciliation-sweep behaviour LLD §8.7/WP-51 describes (a sweep
  may legitimately re-process the same claim).
- **`AuditAction.CLAIM_ACKNOWLEDGED`** — new, logged on every real
  transition. Introduced alongside a new, correctly-scoped
  **`AuditAction.CLAIM_ASSEMBLY_BLOCKED`** for this function's own
  `INVALID_STATE_TRANSITION` guard (no submission yet, or not yet
  `Submitted`) — reusing `CLAIM_SCRUB_BLOCKED` here (as WP-71/75's own
  non-scrub state-transition guards already do) would have mislabeled a
  non-scrub blocker as a scrub one; see "Corrections" below and the ledger
  for why the older sites weren't also changed in this pass.
- **`ClaimSubmissionSerializer.acknowledgedAt`** — API Spec §5.7 p.60's
  exact field name, added alongside the existing raw `acknowledged_at`
  (same coexistence pattern as `status`/`apiStatus`). This surfaced a
  bigger, pre-existing gap: `claimId`/`dispositionFlag`/`submittedAt`/
  `gross`/`patientShare`/`net` have the identical snake_case-vs-camelCase
  mismatch and were **not** fixed in this pass — flagged in the ledger as
  a dedicated follow-up, since it's a broader change across WP-71-75's
  already-shipped serializer, not something WP-76 alone should silently
  expand into.

## WP-77 — Rejection / Failed-Upload handling (Submitted → Rejected)

**Trigger** (SOW §3.10 WP-77 p.45): "A submitted claim returns a rejection
or Failed-Upload report rather than a positive acknowledgement" — the
other outcome DHPO can return for a `Submitted` claim, mutually exclusive
with WP-76's acknowledgement. Same "no HTTP endpoint" treatment as WP-76:
`services.capture_rejection(case, *, actor=None)` is a backend/worker
function only; a client observes the result through `GET .../submission`'s
new `rejection` field.

- **`transport.poll_rejection(transport_handle)`** mocks the same three
  inbound DHPO operations as `poll_acknowledgement` (LLD §8.5/§8.6), but
  always returns the `Failed-Upload Rejection (Triggers Rejected state &
  Correction Loop).json` fixture's one BRVR-business-rule rejection
  (`ECL-VR-014`, Gross < PatientShare + Net) instead of a clean
  acknowledgement. A real caller would receive one or the other from DHPO
  and branch to `capture_acknowledgement`/`capture_rejection` accordingly.
- **Findings are `scrub_finding` rows** — LLD §12.H p.119's own words:
  "Data/Config: scrub_finding (rejection-sourced)." There is no separate
  table for rejection reasons; `capture_rejection` writes one `ScrubFinding`
  per DHPO-reported error (severity always `Blocker` — it already caused a
  hard rejection), reusing the exact same `ruleId`/field/message/fix
  mapping WP-72's own `_finding_dict` uses.
- **This surfaced a real ambiguity**, resolved with a documented,
  timestamp-based rule rather than a schema change:
  `GET .../submission/scrub` (WP-72) and `GET .../submission`'s new
  `rejection` (WP-77) both read from the same `scrub_finding` table, so
  each now filters to its own side using `submitted_at` as the cutoff
  (`serializers._pre_submission_findings` / `_rejection_sourced_findings`)
  — scrub always runs before transmission, rejection capture always runs
  after, so this is a correct, not just convenient, split.
- **No Bedrock/Claude call** drafts "plain-language correction guidance"
  (SOW's own Means & Area for this WP) — DHPO's own `suggestedFix` text is
  used verbatim, the same choice WP-72 already made for BRVR `fix` text.
  Documented as a deferred AI capability, not silently skipped.
- **`rejection.kind` is hardcoded to `FAILED_UPLOAD`** — the only outcome
  the one provided fixture describes; `SCHEMA`/`BUSINESS_RULE`/`DUPLICATE`
  aren't distinguishable from what this mock produces.
- **`AuditAction.CLAIM_REJECTED`** — new, logged on every real transition;
  idempotent like WP-76 (a repeat capture on an already-`Rejected` claim is
  a no-op, not a duplicate-findings bug).
- `claim_submission.acknowledged_at` is reused for the rejection timestamp
  too — the LLD's own column description is "When the clearinghouse
  acknowledged / rejected" (§3.3.7 p.34), one column for both outcomes; no
  separate `rejected_at` column exists.

## WP-78 — Resubmission of corrected claims (Rejected → Submitted → …)

**Trigger** (SOW §3.10 WP-78 p.45): "A claim is in Rejected state with a
resolved correction list (WP-77), and the reviewer has approved the
corrections." Unlike WP-76/77, this **does** have a dedicated endpoint
(API Spec §5.7 p.63) — `POST /v1/cases/{caseId}/submission/resubmit`,
implemented in `views.ClaimSubmissionResubmitView` /
`services.resubmit_claim_submission(case, *, resubmission_type, comment,
attachment_document_id=None, corrected_decision=Approve, notes=None,
actor=None)`.

- **Pipeline** mirrors `submit_claim_submission` (WP-75) exactly, plus a
  reassembly step and the `<Resubmission>` XML element (SOW p.45: "the
  corrected EclaimData is re-run through WP-71 to WP-75"):
  `resubmittable? -> reassemble (recompute Gross/Net + re-run upstream/WP-41
  gates onto the *existing* claim_submission row) -> re-scrub (WP-72,
  mandatory) -> render+sign (with Resubmission element) -> new
  eclaim_payload -> new resubmission row (status=Submitted) ->
  AuditAction.RESUBMISSION`.
- **The original `claim_submission` row is reused, not replaced** — same
  `id`/`claim_id`, only `gross_aed`/`net_aed` recomputed — matching SOW's
  "only corrected fields change; unaffected content is preserved" and "the
  resubmission is linked to the original claim."
- **`claim_submission.status` stays frozen at `Rejected`** once any
  `resubmission` row is lodged against it; the actual in-flight progress
  (Submitted → Acknowledged/Rejected) lives on the `Resubmission.status`
  field instead (LLD §3.3.7 p.36: "A Rejected resubmission can be corrected
  and re-lodged again" — more than one can exist over a claim's life).
  `capture_acknowledgement`/`capture_rejection` (WP-76/77) were generalized
  to transparently operate on whichever is currently pending — the latest
  `resubmission` row if one is in flight, otherwise the original
  `claim_submission` (unchanged, fully backward-compatible behaviour).
- **`serializers.map_db_status_to_api`** now derives `RESUBMITTED` /
  `SUBMITTED_ACKNOWLEDGED` from the latest `resubmission.status` once
  `claim_submission.status == Rejected` — so a claim that is corrected and
  cleanly re-acknowledged is reported as `SUBMITTED_ACKNOWLEDGED` again
  (SOW's postcondition: "it returns to Submitted and, on success, to
  Acknowledged"), not stuck showing `RESUBMITTED` forever.
  `ClaimSubmissionSerializer.rejection` is likewise now gated on
  `apiStatus == "REJECTED"` (not the raw, now-frozen DB status), so a
  superseded original rejection stops being reported once a resubmission
  exists.
- **`<Resubmission>` XML element** (`xml_builder.py`, LLD §3.9.3): appended
  to `<Claim>` when a `resubmission` is passed to
  `claim_submission_xml`/`render_claim_submission_xml`, carrying
  `Type`/`Comment`/`Attachment`. Added to the (self-authored) draft XSD as
  an optional element — none of the four docs' sample XMLs include a
  resubmission, and the real eClaimLink placement (claim-level vs.
  activity-level) is unconfirmed; documented in the ledger as a swap point.
- **`scrub.py`'s "replace" re-scrub semantics fixed for this WP**: `run_scrub`
  used to delete *all* prior `scrub_finding` rows for a submission on every
  call, which would have destroyed WP-77's rejection-sourced findings the
  first time a resubmission's mandatory re-scrub ran. Now the delete is
  scoped to rows created at/before `submitted_at` once a submission has
  ever been submitted — closing the one edge case the WP-77 completion
  check had flagged as open.
- **`GET /v1/cases/{caseId}/submission/attempts`** (API Spec §5.7 p.63,
  `services.submission_attempts`): reconstructs the full,
  append-only attempt history from `eclaim_payload` rows (one per attempt)
  matched positionally against `resubmission` rows ordered by time — no
  dedicated FK ties a payload to "the resubmission it was for" (not in the
  LLD schema), so this pairing is a documented, best-effort reconstruction,
  same spirit as the `submitted_at`-cutoff scrub/rejection-finding split.
  `correlationId` is always `null` (no persisted per-attempt column exists
  anywhere in the schema).
- **`corrected_decision`** (`resubmission.corrected_decision`, LLD §3.3.7
  p.36, `preauth_decision` NOT NULL: "the reviewer's corrected outcome
  (Approve | Deny | Partial)") is a genuine interpretation gap: that
  column/enum describes a *pre-authorization* decision, and none of the
  four documents explain why a *technical claim* resubmission needs one.
  Defaults to `Approve` ("the reviewer approved sending this corrected
  claim") — the only reading consistent with a resubmission happening at
  all — and is overridable by a caller that has a more specific reason.
- **`attachmentDocumentId`** (API Spec §5.7 p.63, optional) has no backing
  Document model/app anywhere in this codebase (checked directly) — when
  supplied it only mints a mock `attachment_s3_key`, never resolved against
  a real document or scanned. LLD §3.9.3 separately calls this "a required
  PDF attachment," which the API spec marks optional (`N`); the API
  contract (what a client actually sends) governs the implementation here,
  and the tension is documented rather than silently resolved one way.

## Corrections carried into this phase (from prior review)

1. **DB status ≠ API status.** `claim_submission.status`
   (`Scrubbing|Submitted|Acknowledged|Rejected`) is never renamed. The API
   vocabulary (`DRAFT|SCRUB_FAILED|SUBMITTED|SUBMITTED_ACKNOWLEDGED|
   REJECTED|RESUBMITTED`) is a read-only, one-way view computed in
   `serializers.map_db_status_to_api`.
2. **AuditEvent ≠ automatic Provenance pair.** Every state-changing
   agent/human action gets an `AuditEvent` (`Claim Assembled`,
   `Claim Scrub Blocked`, …). `Provenance` is only added where something is
   actually derived/transformed and needs lineage back to its source — not
   attached unconditionally to every step.
3. **Group E ownership.** `apps/integrations` (currently an empty scaffold)
   is where the reusable DHPO/eClaimLink adapter — FHIR→XML mapping, BRVR
   conformance validator, PKI signing, EDCH/DHPO transport — should
   eventually live. WP-72/73/74/75 are all implemented today
   (`scrub.py`/`xml_builder.py`/`signing.py`/`transport.py`), but kept
   inside `apps/claim_submission` rather than moved into that adapter, same
   reasoning each carried at the time: nothing else in the platform needs
   them yet, so there's no real consumer to justify the move. This app only
   orchestrates the pipeline and owns the
   `claim_submission`/`scrub_finding`/`resubmission`/`eclaim_payload` row
   lifecycle; it must not reimplement adapter logic that only it can use.
4. **BRVR register.** The full register is `ECL-VR-001…194` from
   `eClaimLink BRVR Release 18 Apr 2022.xlsx` (LLD §3.9.4). Any rules seeded
   before that file is imported are **partial/development coverage only**,
   not a completed WP-72.
5. **`ClaimSubmission.xsd` provenance.** The four Medexa documents specify
   WP-73's output only at the conceptual element level (Header, Claim,
   Encounter, Diagnosis[], Activity[], Observation[] — LLD Chapter 4
   pp.77-80), not field-by-field. The actual XSD is an external DHA/
   eClaimLink artifact and must be confirmed against the Dubai DHA/DHPO/
   eClaimLink source (not just DoH Abu Dhabi's Shafafiya dictionary) before
   being used for real WP-73 conformance validation.
6. **Error envelope + BRVR wording, verified directly against the API
   Specification PDF and the real mock fixture file (not memory/paraphrase)
   — see `MOCK-DATA-LEDGER.md` "Corrections" for the full list**: severity
   casing (`BLOCKER`/`WARNING` on the wire vs. `Blocker`/`Warning` in the
   DB), the `value` field, verbatim rule `message`/`requiredFix` text, the
   `QUERY_OPEN` gate also applying to `POST /submission/scrub`, and the
   `{"error": {code, message, details, correlationId}}` envelope (API Spec
   §3.11) — plus a pre-existing, platform-wide bug found and fixed in the
   process (`config/exceptions.py` was referenced by `settings.py` but
   didn't exist).
