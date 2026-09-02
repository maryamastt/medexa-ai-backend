-- Drift detection and automatic demotion (WP-66) — additive only.
--
-- Four columns, two tables, both pre-auth-owned. Nothing is dropped, renamed or
-- made NOT NULL, so an in-flight deployment reading the old shape keeps working
-- and no other work package is touched.
--
-- Why `shadow_comparison` needs payer and agent_id
-- -----------------------------------------------
-- Authority is granted per (agent × payer) cell, but the comparison rows that
-- justify it carried neither column — only `case_id`. Recent accuracy for one
-- payer therefore could not be computed from them without joining out to the
-- case and back, and the whole point of recomputing the window from the rows
-- (rather than caching a number on the cell) is that the derivation must be
-- cheap enough to run on every authority check. Denormalising the two keys the
-- decision is scoped by is what makes that a single indexed read.
--
-- Both are nullable because rows already exist. A row with no payer simply does
-- not enter any payer's window, which is the conservative reading: an
-- unattributable observation must not be counted as evidence for a payer it may
-- not belong to. It is not counted *against* one either, so historical rows
-- neither inflate nor deflate the recent figure — they age out of relevance,
-- which is what they should do.
--
-- Why the hold lives on `graduation_cell`
-- --------------------------------------
-- `hold_until_cases` is the refractory period after a demotion: no promotion is
-- considered until the cell's lifetime `cases` reaches this value. It is stored
-- as a case count rather than a timestamp deliberately — a wall-clock hold
-- expires on a quiet weekend without a single new observation, which would let
-- an agent regain authority on the strength of no evidence at all. Thirty fresh
-- cases is evidence; thirty hours is not.
--
-- `demoted_at` is for humans, not for logic. Nothing reads it to make a
-- decision; it answers "when did this agent lose authority, and can I correlate
-- that with the ruleset we shipped that morning?", which is the first question
-- an operator asks and previously had no answer.

ALTER TABLE "shadow_comparison" ADD COLUMN IF NOT EXISTS "payer" VARCHAR(128);
ALTER TABLE "shadow_comparison" ADD COLUMN IF NOT EXISTS "agent_id" VARCHAR(64);

-- Covers the window query exactly: equality on the three scoping columns, then
-- DESC on the sort key, so the planner reads the newest N rows straight from the
-- index without a sort step.
CREATE INDEX IF NOT EXISTS "shadow_comparison_window_idx"
  ON "shadow_comparison" ("tenant_id", "agent_id", "payer", "detected_at" DESC);

ALTER TABLE "graduation_cell" ADD COLUMN IF NOT EXISTS "hold_until_cases" INTEGER;
ALTER TABLE "graduation_cell" ADD COLUMN IF NOT EXISTS "demoted_at" TIMESTAMP(3);
