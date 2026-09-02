import {
  AdjustmentExpectationKind,
  AdjustmentExpectationStatus,
  AdjustmentMatchResult,
  CrossEraSuggestionStatus,
  InvestigationStatus,
  OverpaymentCaseStatus,
  ParseStatus,
  PaymentStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  ReconStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';

export class DuplicateRemittanceError extends Error {
  constructor(
    public readonly transactionReference: string,
    public readonly existingId?: string,
  ) {
    super(`Remittance transaction '${transactionReference}' was already ingested.`);
    this.name = 'DuplicateRemittanceError';
  }
}

export interface RemitLineEntity {
  id: string;
  tenantId: string;
  remittanceId: string;
  activityId: string;
  code: string;
  netAed: number;
  paymentAmountAed: number;
  /** WP-80: billed net − PaymentAmount */
  varianceAed: number;
  denialCodeId?: string | null;
  status: RemitLineStatus;
  serviceLineId?: string | null;
  adjustmentReason?: string | null;
  /** Set when a cross-ERA supplemental/recoupment line was applied to a ledger entry. */
  crossEraMatched?: boolean;
  start?: string | null;
  type?: string | null;
  quantity?: number | null;
  clinician?: string | null;
  createdAt: Date;
}

export interface RemittanceEntity {
  id: string;
  tenantId: string;
  claimSubmissionId: string;
  paymentReference: string;
  transactionReference?: string | null;
  idPayer?: string | null;
  dateSettlement: Date;
  xmlS3Key: string;
  receivedAt: Date;
  parseStatus: ParseStatus;
  parseError?: string | null;
  /** Doc era extras for round-trip into agent input (quantity/type/start + parseErrors). */
  eraMeta?: {
    parseErrors?: string[];
    lines?: Record<
      string,
      { quantity?: number | null; type?: string | null; start?: string | null }
    >;
  } | null;
  createdAt: Date;
  updatedAt: Date;
  lines?: RemitLineEntity[];
  /** Provider-level adjustments (PLB) on remittance envelope — not tied to a service line. */
  plbAdjustments?: PlbAdjustmentEntity[];
}

export interface PlbAdjustmentEntity {
  reason: string;
  reference?: string | null;
  amountAed: number;
  claimRef?: string | null;
}

export interface ReconciliationEntity {
  id: string;
  tenantId: string;
  caseId: string;
  claimId: string;
  payerId: string;
  billedAed: number;
  paidAed: number;
  varianceAed: number;
  status: ReconStatus;
  postedAt?: Date | null;
  remittanceId?: string | null;
  agentDecisionId?: string | null;
  investigationStatus: InvestigationStatus;
  /** WP-86 data discrepancy: ERA untrusted — block post until cleared. */
  dataIssueFlag?: boolean;
  dataIssueNotes?: string | null;
  /** Cross-ERA match proposals awaiting human Accept/Reject (Assist/Shadow). */
  pendingCrossEraMatches?: CrossEraMatchSuggestionEntity[];
  createdAt: Date;
  updatedAt: Date;
  decision?: string | null;
  confidence?: number | null;
  recommendedAction?: string | null;
  explanation?: string | null;
  riskFlags?: string[];
  citedRuleIds?: string[];
  humanReviewStatus?: 'pending' | 'accepted' | 'rejected' | 'escalated' | null;
  humanDecision?: string | null;
  overrideReason?: string | null;
  reviewedById?: string | null;
  reviewedAt?: Date | null;
  /** Stored agent actions for Assist Accept replay (also in AgentDecision.inputsRef.actions). */
  pendingActions?: {
    shouldPost: boolean;
    varianceCase: {
      amountAed: number;
      reasonCode: string;
      denialCodeId: string | null;
      reason: string;
    } | null;
    denialHandoff: {
      claimId: string;
      caseId: string;
      payerId: string;
      amountAed: number;
      denialCode: string;
      denialReason: string;
      reasonCode: string;
      remittanceId: string;
    } | null;
  } | null;
  remittance?: RemittanceEntity | null;
  variances?: VarianceEntity[];
  exceptions?: ReconExceptionEntity[];
}

export interface RemittanceAdjustmentExpectationEntity {
  id: string;
  tenantId: string;
  claimId: string;
  activityId: string;
  serviceLineId?: string | null;
  kind: AdjustmentExpectationKind;
  expectedAed: number;
  remainingAed: number;
  recoveredAed: number;
  status: AdjustmentExpectationStatus;
  originRemittanceId: string;
  reconciliationId: string;
  varianceId?: string | null;
  overpaymentCaseId?: string | null;
  appliedRemittanceIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface OverpaymentCaseEntity {
  id: string;
  tenantId: string;
  claimId: string;
  activityId: string;
  serviceLineId?: string | null;
  contractedAed: number;
  paidAed: number;
  overpaymentAed: number;
  status: OverpaymentCaseStatus;
  originRemittanceId: string;
  reconciliationId: string;
  ledgerExpectationId: string;
  recoveredAed: number;
  notes?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrossEraMatchSuggestionEntity {
  id: string;
  reconciliationId: string;
  remittanceId: string;
  remitLineId: string;
  expectationId: string;
  claimId: string;
  activityId: string;
  paymentAed: number;
  matchResult: AdjustmentMatchResult;
  serviceLineId?: string | null;
  status: CrossEraSuggestionStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface VarianceEntity {
  id: string;
  tenantId: string;
  reconciliationId: string;
  remitLineId?: string | null;
  serviceLineId?: string | null;
  amountAed: number;
  denialCodeId?: string | null;
  reason?: string | null;
  reasonCode: VarianceReasonCode;
  status: VarianceStatus;
  ownerId?: string | null;
  /** Display name persisted in Variance.createdBy when no AppUser UUID owner. */
  ownerDisplayName?: string | null;
  dueAt?: Date | null;
  resolvedAed?: number | null;
  resolvedAt?: Date | null;
  routedToAppeal: boolean;
  appealId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReconExceptionEntity {
  id: string;
  tenantId: string;
  reconciliationId: string;
  kind: ReconExceptionKind;
  activityId: string;
  serviceLineId?: string | null;
  remitLineId?: string | null;
  status: ReconExceptionStatus;
  resolutionKind?: ReconExceptionResolutionKind | null;
  resolutionNotes?: string | null;
  resolvedById?: string | null;
  resolvedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceLineReference {
  id: string;
  caseId: string;
  activityId: string;
  code: string;
  netAed: number;
  priorAuthorizationId?: string | null;
}

export interface CaseReference {
  id: string;
  caseRef: string;
  tenantId: string;
  payerId: string;
  patientName?: string;
  payerName?: string;
  paymentStatus: PaymentStatus;
  status: string;
  submissionStatus: SubmissionStatus;
  serviceLines?: ServiceLineReference[];
}

export interface ClaimSubmissionReference {
  id: string;
  tenantId: string;
  caseId: string;
  claimId: string;
  payerId: string;
  submissionStatus: SubmissionStatus;
  case?: CaseReference;
}
