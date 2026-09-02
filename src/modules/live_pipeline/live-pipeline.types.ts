export type LivePipelineRunStatus =
  | 'AWAITING_ELIGIBILITY_CONFIRM'
  | 'AWAITING_DOC_SATISFACTION'
  | 'AWAITING_SUBMIT'
  | 'AWAITING_INVESTIGATION'
  | 'HALTED_PREAUTH'
  | 'HALTED_SCRUB'
  | 'COMPLETE'
  | 'FAILED';

export type LivePipelineAwaitingAction =
  | 'confirm_eligibility'
  | 'satisfy_docs'
  | 'submit_claim';

export type LiveAgentName =
  | 'ELIGIBILITY'
  | 'PRE_AUTH'
  | 'CLAIM_SUBMISSION'
  | 'RECONCILIATION'
  | 'DENIAL_APPEAL';

export type StepRouting = {
  flags: Record<string, unknown>;
  takenRoute: string;
  nextStage: string | null;
  reason: string;
};

export type StepEvidence = {
  agentDecisionId?: string;
  agentRunId?: string;
  submissionId?: string;
  reconciliationId?: string;
  varianceId?: string;
  denialCaseId?: string;
  appealId?: string;
};

export type LivePipelineStep = {
  agent: LiveAgentName;
  status: 'succeeded' | 'failed' | 'divergence';
  decision: string;
  narrative: string;
  error: string | null;
  durationMs: number;
  data: {
    input_payload: Record<string, unknown>;
    output_payload: Record<string, unknown>;
    routing?: StepRouting;
    evidence?: StepEvidence;
    era_artifact?: Record<string, unknown>;
    intake: Record<string, unknown>;
    rules: Array<{ name: string; status: string; details: string }>;
    ai_reasoning: Record<string, unknown>;
    output_payload_raw?: Record<string, unknown>;
  };
  attempt?: number;
};

export type LivePipelineRun = {
  operationId: string;
  tenantId: string;
  profileKey: string;
  scenario: string;
  status: LivePipelineRunStatus;
  awaitingAction?: LivePipelineAwaitingAction;
  visitId?: string;
  caseId?: string;
  serviceOrderId?: string;
  eraArtifact?: Record<string, unknown>;
  steps: LivePipelineStep[];
  attempts: Partial<Record<LiveAgentName, LivePipelineStep[]>>;
  finalStatus?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type ReadinessCheck = {
  key: string;
  ok: boolean;
  blocker: boolean;
  detail: string;
};
