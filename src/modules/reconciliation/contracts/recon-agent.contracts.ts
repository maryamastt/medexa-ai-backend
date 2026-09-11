/**
 * Token-minimal ReconciliationAgent I/O contracts (docs/reconciliation_agent_*.json).
 * Agent never touches DB; service strips/persists around these shapes.
 */
import {
  AgentMode,
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionStatus,
  ReconStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
} from '../enums';

export interface ReconAgentActivityInput {
  activityId: string;
  code: string;
  netAed: number;
}

export interface ReconAgentEraLineInput {
  activityId: string;
  code: string;
  netAed: number;
  paymentAmountAed: number;
  denialCodeId: string | null;
  /** Payer CARC/RARC text — required for WP-81 UNDERPAID vs SHORT_PAID. */
  adjustmentReason?: string | null;
  quantity?: number | null;
  type?: string | null;
  start?: string | null;
  /** Manual WP-86 Correlated link — ERA line pays a billed line with a different activity ID. */
  serviceLineId?: string | null;
}

export interface ReconAgentInput {
  mode: AgentMode;
  materialityToleranceAed: number;
  claim: {
    claimId: string;
    caseId: string;
    payerId: string;
    submissionStatus: SubmissionStatus | string;
    activities: ReconAgentActivityInput[];
  };
  era: {
    remittanceId: string;
    paymentReference: string | null;
    dateSettlement: string | null;
    idPayer: string | null;
    parseErrors: string[];
    lines: ReconAgentEraLineInput[];
  };
  openExceptionActivityIds: string[];
  /** Full exception history for WP-86 idempotent scan (incl. resolved — no resurrection). */
  existingExceptions?: Array<{
    kind: ReconExceptionKind | string;
    activityId: string;
    status: ReconExceptionStatus | string;
  }>;
  hasOpenVariance: boolean;
}

export interface ReconAgentLineOutput {
  activityId: string;
  status: RemitLineStatus | ReconStatus | string;
  netAed: number;
  paymentAmountAed: number;
  varianceAed: number;
  denialCodeId: string | null;
  serviceLineMatched: boolean;
}

export interface ReconAgentExceptionOutput {
  kind: ReconExceptionKind | string;
  activityId: string | null;
  status: ReconExceptionStatus | string;
}

export interface ReconAgentVarianceCase {
  amountAed: number;
  reasonCode: VarianceReasonCode | string;
  denialCodeId: string | null;
  reason: string;
}

export interface ReconAgentDenialHandoff {
  claimId: string;
  caseId: string;
  payerId: string;
  amountAed: number;
  denialCode: string;
  denialReason: string;
  reasonCode: string;
  remittanceId: string;
}

export interface ReconAgentOutput {
  agentKey: 'reconciliation';
  decision: string;
  recommendedAction: string;
  explanation: string;
  confidence: number;
  citedRuleIds: string[];
  rollup: {
    billedAed: number;
    paidAed: number;
    varianceAed: number;
    status: ReconStatus | string;
    investigationStatus: InvestigationStatus | string;
  };
  lines: ReconAgentLineOutput[];
  exceptions: ReconAgentExceptionOutput[];
  actions: {
    shouldPost: boolean;
    varianceCase: ReconAgentVarianceCase | null;
    denialHandoff: ReconAgentDenialHandoff | null;
  };
}
