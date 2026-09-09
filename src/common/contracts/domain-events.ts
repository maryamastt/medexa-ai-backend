/**
 * Domain events — API Spec Chapter 6.
 * Transport (EventBridge / SQS) lives in infrastructure; this file is the schema.
 *
 * ── The divergence this file now closes, and how ───────────────────────────
 * §6.2 fixes one envelope for *every* event on *every* transport:
 *
 *     { id, type, version, occurredAt, tenantId, subject, actor,
 *       correlationId, data, links }
 *
 * This file shipped `{ eventId, name, occurredAt, tenantId, correlationId,
 * causationId, payload }` — three fields renamed and four missing. That is not a
 * pre-auth defect: `makeDomainEvent` is shared, and ambient-listening,
 * rcm-pipeline and reconciliation all publish through it, so *every* agent was
 * emitting a non-conformant envelope. An external consumer subscribing to the
 * bus would have found nothing matching the contract it was handed.
 *
 * ── Why the old field names are still here ─────────────────────────────────
 * The canonical §6.2 fields are added; `eventId` / `name` / `payload` remain as
 * deprecated aliases carrying identical values. That is deliberate, and it is
 * the difference between fixing this and breaking four other work packages:
 *
 *   · `rcm-pipeline/services/rcm-pipeline-dispatch.service.ts` reads
 *     `envelope.eventId`, `envelope.name` and `envelope.payload`.
 *   · `ambient-listening/services/scribe-outbox.ts` reads `event.name`.
 *   · `reconciliation.service.ts` stores `DomainEventEnvelope[]`.
 *
 * A rename would be a compile error in three other teams' files and a silent
 * behaviour change in any consumer reading persisted `outbox_event.payload`
 * rows written before the change. Emitting both shapes costs a few bytes per
 * event and lets each owner migrate when they choose; the aliases can be deleted
 * once no reader references them. Publishing a *second*, differently-shaped
 * envelope from pre-auth alone was the one option that would have made the bus
 * worse rather than better — two shapes on one topic is harder to consume than
 * one wrong shape.
 *
 * Payload fields are not duplicated: `data` and `payload` are the same object
 * reference, not a copy.
 */

export type DomainEventName =
  | 'eligibility.check.completed'
  | 'preauth.assessment.ready'
  | 'preauth.packet.submitted'
  | 'preauth.payer.decision.received'
  | 'preauth.pending_review'
  | 'preauth.assessed'
  | 'preauth.reassessed'
  | 'preauth.decided'
  | 'preauth.review.sla_breached'
  | 'rules.learned.promoted'
  | 'rules.learned.activated'
  | 'case.status.changed'
  | 'case.created'
  | 'case.ready_for_rcm'
  | 'encounter.attested'
  | 'scribe.note.generated'
  | 'scribe.failed'
  | 'reconciliation.remittance.ingested'
  | 'reconciliation.payment.posted'
  | 'reconciliation.variance.flagged'
  | 'reconciliation.variance.resolved'
  | 'reconciliation.exception.resolved'
  | 'reconciliation.adjustment.matched'
  | 'reconciliation.data_issue.flagged'
  | 'variance.investigation_opened'
  | 'variance.routed_to_appeal'
  | 'variance.written_off'
  /*
    §6.4 names `preauth.submitted` in the pre-authorization catalogue ("Prior.Request
    transmitted"). Only `preauth.packet.submitted` existed, so a consumer written
    against the published catalogue subscribed to a topic nothing ever emitted.
    Both are declared: the catalogue name is what submission now publishes, and
    the older name stays valid so an existing subscriber is not cut off.
  */
  | 'preauth.submitted'
  /*
    Emitted by `shadow-graduation.service.ts`, which wrote them as bare string
    literals straight into `outbox_event.topic` — bypassing this union entirely,
    so a typo in either would have been a silently undeliverable event rather
    than a compile error. Naming them here is what makes the closed vocabulary
    actually closed.
  */
  | 'preauth.rule.proposed'
  | 'preauth.agent.demoted'

/** §4.8 `ActorRef` — who or what caused the change. */
export interface EventActorRef {
  kind: 'HUMAN' | 'AGENT' | 'SYSTEM' | 'INTEGRATION';
  id: string;
  displayName?: string;
}

/** §6.2 `subject` — the primary resource the event is about. */
export interface EventSubject {
  type: 'VISIT' | 'ORDER' | 'AUTHORIZATION' | 'CASE' | 'CLAIM' | 'TENANT';
  id: string;
}

export interface DomainEventEnvelope<TPayload = Record<string, unknown>> {
  /* ── API Spec §6.2 canonical fields ──────────────────────────────────── */

  /** Unique event id — the deduplication key for consumers. */
  id: string;
  /** Event name from the §6.4 catalogue. */
  type: DomainEventName;
  /** Payload schema version (§6.7). */
  version: string;
  /** When the change happened, not when it was delivered. */
  occurredAt: string;
  tenantId: string;
  /** The primary resource, e.g. `{ type: 'ORDER', id: '…' }`. */
  subject: EventSubject;
  actor: EventActorRef;
  /** Trace id threading the whole causal chain. Required by §6.2. */
  correlationId: string;
  /** Event-specific payload — see §6.4. */
  data: TPayload;
  /** Ready-made API paths for the subject, e.g. `{ self: '/v1/orders/…' }`. */
  links?: Record<string, string>;

  /* ── Deprecated aliases ──────────────────────────────────────────────── */

  /** @deprecated Use `id`. Retained so existing readers keep working. */
  eventId: string;
  /** @deprecated Use `type`. */
  name: DomainEventName;
  /** @deprecated Use `data`. Same object reference, not a copy. */
  payload: TPayload;
  /**
   * Not part of §6.2. Kept because it carries real information the spec
   * envelope has no field for — which event caused this one — and dropping it
   * would lose causal chains already being recorded.
   */
  causationId?: string;
}

export interface EligibilityCheckCompletedPayload {
  eligibilityCheckId: string;
  visitId: string;
  caseId?: string | null;
  outcome: string;
  authRequired?: boolean | null;
  readinessScore: number;
  requestedCptCode?: string;
}

export interface PreauthAssessmentReadyPayload {
  authorizationRequestId: string;
  serviceOrderId: string;
  visitId: string;
  requirement: string;
  reviewStatus: string;
  missingDocumentCount: number;
}

export interface PreauthReviewSlaBreachedPayload {
  authorizationRequestId: string;
  serviceOrderId: string;
  reviewStatus: string;
  dueAt: string;
  minutesOverdue: number;
  escalatedTo: string;
}

export interface LearnedRulePromotedPayload {
  ruleId: string;
  code: string;
  divergenceResolutionId: string;
  status: 'Under review';
}

export interface ScribeNoteGeneratedPayload {
  scribeSessionId: string;
  consultationNoteId: string;
  encounterId: string;
  noteKind: 'SOAP';
  stub: boolean;
  promptVersion: string;
}

export interface ScribeFailedPayload {
  scribeSessionId: string;
  encounterId?: string;
  stage: 'soap_generation';
  reason: string;
}

/** WP-31 — PHI-free Case-ready orchestration event (EventBridge only). */
export interface CaseReadyForRcmPayload {
  schemaVersion: '1';
  caseId: string;
  consultationNoteId: string;
  visitId: string;
  encounterId: string;
  workflowStep: string;
  signedAt: string;
  contentHashHex: string;
}

/**
 * Priority order for inferring an event's subject from its payload.
 *
 * Every existing caller of `makeDomainEvent` predates the `subject` field, so it
 * is inferred rather than demanded — requiring it would have been the rename
 * problem in a different hat. The order is most-specific-first and follows
 * Group R: WP-173 makes the *service order* the subject of an authorization
 * decision, and WP-167 makes the visit the root entity, so an event that names
 * an order is about that order even when it also carries the case it will later
 * roll up into.
 *
 * Callers that know better pass `subject` explicitly and skip this entirely.
 */
const SUBJECT_KEYS: ReadonlyArray<[string, EventSubject['type']]> = Object.freeze([
  ['serviceOrderId', 'ORDER'],
  ['authorizationRequestId', 'AUTHORIZATION'],
  ['caseId', 'CASE'],
  ['claimId', 'CLAIM'],
  ['visitId', 'VISIT'],
]);

function inferSubject(tenantId: string, payload: unknown): EventSubject {
  if (typeof payload === 'object' && payload !== null) {
    const bag = payload as Record<string, unknown>;
    for (const [key, type] of SUBJECT_KEYS) {
      const value = bag[key];
      if (typeof value === 'string' && value.length > 0) return { type, id: value };
    }
  }
  /*
    Nothing identifiable in the payload. The tenant is the honest fallback: it is
    always true, and it is visibly not a resource id, so a consumer routing on
    `subject.type` sees "this event names no resource" rather than being handed a
    plausible-looking id that points at nothing.
  */
  return { type: 'TENANT', id: tenantId };
}

/** Default actor. Most events are raised by the platform itself, not a person. */
const SYSTEM_ACTOR: EventActorRef = Object.freeze({
  kind: 'SYSTEM',
  id: 'medexa-backend',
  displayName: 'Medexa Platform',
});

export function makeDomainEvent<T>(
  name: DomainEventName,
  tenantId: string,
  payload: T,
  meta?: {
    eventId?: string;
    correlationId?: string;
    causationId?: string;
    /** §6.2 payload schema version. Defaults to '1' (§6.7). */
    version?: string;
    subject?: EventSubject;
    actor?: EventActorRef;
    links?: Record<string, string>;
  },
): DomainEventEnvelope<T> {
  const id = meta?.eventId ?? crypto.randomUUID();
  /*
    §6.2 makes `correlationId` required. Defaulting it to the event's own id is
    the honest reading when no trace was threaded in: this event *is* the root of
    its causal chain. Leaving it undefined would emit an envelope that fails its
    own contract, and a consumer correlating on it would silently group every
    untraced event from every tenant under `undefined`.
  */
  const correlationId = meta?.correlationId ?? id;
  const subject = meta?.subject ?? inferSubject(tenantId, payload);

  return {
    // §6.2 canonical
    id,
    type: name,
    version: meta?.version ?? '1',
    occurredAt: new Date().toISOString(),
    tenantId,
    subject,
    actor: meta?.actor ?? SYSTEM_ACTOR,
    correlationId,
    data: payload,
    ...(meta?.links ? { links: meta.links } : {}),

    // Deprecated aliases — same values, so a reader of either sees one event.
    eventId: id,
    name,
    payload,
    causationId: meta?.causationId,
  };
}
