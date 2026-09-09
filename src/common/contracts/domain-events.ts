/**
 * Domain events — API Spec Ch.6 shapes (payload contracts).
 * Transport (EventBridge / SQS) lives in infrastructure; this file is the schema.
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

export interface DomainEventEnvelope<TPayload = Record<string, unknown>> {
  eventId: string;
  name: DomainEventName;
  occurredAt: string;
  tenantId: string;
  correlationId?: string;
  causationId?: string;
  payload: TPayload;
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

export function makeDomainEvent<T>(
  name: DomainEventName,
  tenantId: string,
  payload: T,
  meta?: { eventId?: string; correlationId?: string; causationId?: string },
): DomainEventEnvelope<T> {
  return {
    eventId: meta?.eventId ?? crypto.randomUUID(),
    name,
    occurredAt: new Date().toISOString(),
    tenantId,
    correlationId: meta?.correlationId,
    causationId: meta?.causationId,
    payload,
  };
}
