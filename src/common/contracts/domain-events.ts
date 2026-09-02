/**
 * Domain events — API Spec Ch.6 shapes (payload contracts).
 * Transport (EventBridge / SQS) lives in infrastructure; this file is the schema.
 */

export type DomainEventName =
  | 'visit.registered'
  | 'eligibility.bypassed'
  | 'bypass.reconciled'
  | 'eligibility.check.completed'
  | 'preauth.assessment.ready'
  | 'preauth.packet.submitted'
  | 'preauth.payer.decision.received'
  | 'preauth.pending_review'
  | 'preauth.assessed'
  | 'preauth.decided'
  | 'rules.learned.promoted'
  | 'rules.learned.activated'
  | 'case.status.changed'
  | 'case.created'
  | 'case.ready_for_rcm'
  | 'encounter.attested';

export interface DomainEventEnvelope<TPayload = Record<string, unknown>> {
  eventId: string;
  name: DomainEventName;
  occurredAt: string;
  tenantId: string;
  correlationId?: string;
  causationId?: string;
  payload: TPayload;
}

export interface VisitRegisteredPayload {
  visitId: string;
  patientId: string;
  facilityId: string;
  department: string;
  visitType: string;
  coverageId?: string | null;
  selfPay?: boolean;
}

export interface EligibilityBypassedPayload {
  visitId: string;
  eligibilityId: string;
  authorizedBy: string;
  justification: string;
}

export interface BypassReconciledPayload {
  visitId: string;
  eligibilityId: string;
  reconciliationCheckId: string;
  outcome: string;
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

export interface LearnedRulePromotedPayload {
  ruleId: string;
  code: string;
  divergenceResolutionId: string;
  status: 'Under review';
}

/** WP-31 — clinical→revenue handoff (IDs only; no PHI). */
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
