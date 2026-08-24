# Group H â€” Mock Data Ledger (NestJS)

Mirrors Django `MOCK-DATA-LEDGER.md` swap points for the Nest port.

| # | Component | Nest location | Swap point |
|---|-----------|---------------|------------|
| 1 | Claim assembly (WP-71) | `claim-assembly.service.ts`, `claim-mapper.ts` ? `src/fhir` Group D | Done ? `caseToFhirClaim` / `getClaimForCase` |
| 2 | BRVR register (WP-72) | `brvr.constants.ts`, `brvr-scrub.service.ts`, migration seed | Import real register; add check fn per rule id |
| 3 | registerVersion | `MOCK_REGISTER_VERSION` in `brvr.constants.ts` | Real register version tag on import |
| 4 | Draft XSD (WP-73) | `xsd/ClaimSubmission_Medexa_Draft.xsd`, structural validator in `claim-submission-xml.service.ts` | Official DHA/eClaimLink XSD + libxml validator |
| 5 | Mock PKI signer (WP-74) | `claim-signing.service.ts`, `MOCK_SIGNING_ALGORITHM` | KMS-backed signer (LLD Â§9.5) |
| 6 | Mock EDCH transport (WP-75) | `services/edch-transport.ts` â€” always accepts, always acks/rejects | Real DHPO SOAP/EDCH adapter |
| 7 | Mock rejection fixture (WP-77) | `edch-transport.pollRejection` â€” always returns ECL-VR-014 FAILED_UPLOAD | Real DHPO inbound stream |
| 8 | `attachment_s3_key` (WP-78) | Random UUID key, no object-store write | Real S3 + virus-scan |

Mock data enters via DB rows (`local=true`) or constants file â€” never inline in service logic.


## WP-75/76/77/78 — Submit, ACK, Reject, Resubmit — NestJS port (2026-08-24)

**Status:** all four implemented and tested.

**New files:**
- `services/claim-pipeline.service.ts` — full WP-75?78 pipeline (submit, captureAcknowledgement, captureRejection, resubmitClaimSubmission, escalation)
- `services/edch-transport.ts` — mock DHPO EDCH adapter (upload / ack / reject)
- `serializers/submission.serializer.ts` — `Submission` + `SubmissionAttempts` shapes
- `exceptions/transport-unavailable.exception.ts` — 503 DEPENDENCY_UNAVAILABLE

**Controller routes added:**
- `GET  /api/v1/cases/:caseId/submission`
- `POST /api/v1/cases/:caseId/submission` ? 202 OperationStatus
- `POST /api/v1/cases/:caseId/submission/resubmit` ? 202 OperationStatus
- `GET  /api/v1/cases/:caseId/submission/attempts`

**Behavior parity (Django ? Nest):**
- WP-75: assemble (idempotent) ? scrub ? render+sign ? eclaim_payload ? status=Submitted
- WP-76: Submitted ? Acknowledged (idempotent; operates on latest resubmission)
- WP-77: Submitted ? Rejected; writes rejection-sourced scrub_finding rows
- WP-78: reassemble ? re-scrub ? render with <Resubmission> element ? new eclaim_payload ? Resubmission row
- Repeated-rejection escalation: CLAIM_REJECTION_ESCALATED audit after 2 rejections
- syncCase sets case.submissionStatus on every transition

**Tests:** 62 total across 11 suites, all pass (`tsc --noEmit` + `npm run build` also clean)
