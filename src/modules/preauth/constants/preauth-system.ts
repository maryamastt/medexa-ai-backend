/**
 * Well-known identities for automated pre-auth transitions (HLD §7 audit trail).
 *
 * SLA escalation runs without a human principal; the actor id must still be a
 * valid uuid for `preauth_review.actor_id`.
 */
export const PREAUTH_SLA_SYSTEM_ACTOR_ID =
  '00000000-0000-4000-8000-000000000099';

/** Rationale prefix so operators can distinguish system vs human escalations. */
export const SLA_ESCALATION_RATIONALE =
  '[sla_breach] Review SLA exceeded — auto-escalated for supervisor attention';
