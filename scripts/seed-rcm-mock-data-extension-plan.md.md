# Implementation Plan: Correcting `seed-rcm-mock-data.ts`

Based on the deep evaluation of the mock data seeder against the architectural specifications (LLD, HLD, SOW), the following targeted modifications will be implemented to correct schema violations and implement missing scopes for Denial Appeal and Ambient Listening.

## Proposed Changes

### 1. Fix `appeal_draft` Schema Violation
- **Current State:** `appeal_draft` is inserted as a plain string in `denial_case` and `appeal`.
- **Target State:** Change the insertions to `JSON.stringify(...)` matching the structured interface required by WP-90 (`intro`, `closing`, `rebuttals`, `citations`, `missingEvidence`).

### 2. Add Missing Priority Queue Data (WP-91)
- **Current State:** The `appeal` table insertion completely omits the scoring attributes that drive the priority queue.
- **Target State:** Add `urgency_score`, `value_score`, `winnability_score`, `priority_score`, `regulatory_citation`, `submitted_at`, and `outcome_at` to the SQL query and populate them with synthetic values (e.g., `urgency_score: 45.00, priority_score: 85.00`).

### 3. Add Regulatory Denial Categories (WP-94, WP-95, WP-96)
- **Current State:** Only `denial_case` and `appeal` are seeded.
- **Target State:** Introduce an FWA recovery workflow for at least one synthetic patient. We will seed:
  - `recovery_case`: Payer clawback due to a coding error.
  - `hical_report`: Mandatory DHIC FWA report for the clawback.
  - `complaint_case`: Patient grievance escalating to DHIC.

### 4. Fix `note_section` ENUM Violation (WP-170)
- **Current State:** The seeder creates one `note_section` labeled `'PLAN'`.
- **Target State:** Change `'PLAN'` to `'MDM'` (Medical Decision Making). Then, add the remaining 4 mandatory sections (`'ChiefComplaint'`, `'HPI'`, `'Histories'`, `'PhysicalExamination'`) with mock encrypted bodies to satisfy the requirement that a signed note must have all five sections.

### 5. Add Missing Provenance & AI Audit (WP-39, WP-40)
- **Current State:** `scribe_session` exists, but there is no proof of the AI generation (`ai_invocation` and `provenance`).
- **Target State:** Add `ai_invocation` (logging the Claude Sonnet call for the SOAP note generation) and `provenance` records linking the `consultation_note` back to the invocation and the scribe session.

### 6. Add Documentation Query (WP-175)
- **Current State:** Missing completely.
- **Target State:** Seed a `documentation_query` (status 'Closed', reason 'MissingLaterality') along with a corresponding `consultation_note` where `note_kind = 'Addendum'` answering the query.

## Next Steps
Upon your approval of this plan, I will programmatically edit `seed-rcm-mock-data.ts` to apply these exact changes based on the data definitions defined in `seed_changes.json`.
