-- ============================================================================
-- Finding C7 — give the DHA/NABIDH regulatory layer (L2) something to evaluate.
--
-- Before this migration `regulatory_rule` held only prose (title, summary,
-- full_text, citation). `regulatory-layer.service.ts` therefore had no predicate
-- to test and emitted Pass for every row, which made its own aggregate `hasFail`
-- branch unreachable: the layer the HLD gives *precedence over* Medexa business
-- rules had no way to say no.
--
-- Finding C6 addendum — persist the release-gate reason code on the order, so
-- HLD §7's "reason code" is durable rather than log-only.
--
-- All columns are nullable or defaulted, so this is a forward-only, non-locking
-- change safe to apply to a populated table. Existing rows become
-- unconditional OBLIGATION/BLOCKING/Active rules with an open effective window,
-- which reproduces today's behaviour exactly — the migration changes what the
-- layer *can* express, not what it currently decides.
-- ============================================================================

ALTER TABLE "regulatory_rule"
  ADD COLUMN IF NOT EXISTS "criteria"        JSONB,
  ADD COLUMN IF NOT EXISTS "polarity"        VARCHAR(16) NOT NULL DEFAULT 'OBLIGATION',
  ADD COLUMN IF NOT EXISTS "severity"        VARCHAR(16) NOT NULL DEFAULT 'BLOCKING',
  ADD COLUMN IF NOT EXISTS "status"          VARCHAR(16) NOT NULL DEFAULT 'Active',
  ADD COLUMN IF NOT EXISTS "effective_from"  TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "effective_to"    TIMESTAMP(3);

-- Domain integrity in the database, not only in TypeScript. The register is
-- operator-editable data and is also loaded by seed scripts and (per the SOW)
-- by a DHA corpus importer, so the application layer is not the only writer.
-- A CHECK constraint is the cheapest way to make an out-of-vocabulary value
-- impossible rather than merely unhandled.
ALTER TABLE "regulatory_rule"
  DROP CONSTRAINT IF EXISTS "regulatory_rule_polarity_check";
ALTER TABLE "regulatory_rule"
  ADD CONSTRAINT "regulatory_rule_polarity_check"
  CHECK ("polarity" IN ('OBLIGATION', 'PROHIBITION'));

ALTER TABLE "regulatory_rule"
  DROP CONSTRAINT IF EXISTS "regulatory_rule_severity_check";
ALTER TABLE "regulatory_rule"
  ADD CONSTRAINT "regulatory_rule_severity_check"
  CHECK ("severity" IN ('BLOCKING', 'ADVISORY'));

ALTER TABLE "regulatory_rule"
  DROP CONSTRAINT IF EXISTS "regulatory_rule_status_check";
ALTER TABLE "regulatory_rule"
  ADD CONSTRAINT "regulatory_rule_status_check"
  CHECK ("status" IN ('Active', 'Under review', 'Retired'));

-- An inverted effective window would silently exclude a rule from every
-- assessment — a compliance rule that is present but never evaluated is worse
-- than an absent one, because it looks like coverage.
ALTER TABLE "regulatory_rule"
  DROP CONSTRAINT IF EXISTS "regulatory_rule_effective_window_check";
ALTER TABLE "regulatory_rule"
  ADD CONSTRAINT "regulatory_rule_effective_window_check"
  CHECK (
    "effective_from" IS NULL
    OR "effective_to" IS NULL
    OR "effective_from" <= "effective_to"
  );

-- Indexes matching the scoped load in `loadApplicableRules()`. The prior query
-- read the entire table on every assessment with no status or date predicate.
CREATE INDEX IF NOT EXISTS "regulatory_rule_status_category_idx"
  ON "regulatory_rule" ("status", "category");
CREATE INDEX IF NOT EXISTS "regulatory_rule_status_effective_idx"
  ON "regulatory_rule" ("status", "effective_from", "effective_to");

-- ---------------------------------------------------------------------------
-- Release-gate reason code on the order (finding C6 / HLD §7).
-- ---------------------------------------------------------------------------
ALTER TABLE "service_order"
  ADD COLUMN IF NOT EXISTS "release_block_code"   VARCHAR(48),
  ADD COLUMN IF NOT EXISTS "release_block_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "release_evaluated_at" TIMESTAMP(3);
