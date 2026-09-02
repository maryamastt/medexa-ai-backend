/**
 * Build / parse ReconciliationAgent I/O (docs/reconciliation_agent_*.json).
 * Agent never touches the DB — service uses these helpers around evaluate().
 */
import { randomUUID } from 'crypto';
import {
  ReconAgentInput,
  ReconAgentOutput,
} from '../contracts/recon-agent.contracts';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  AgentMode,
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionStatus,
  RemitLineStatus,
  ReconStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';

export type EraMetaStored = {
  parseErrors?: string[];
  lines?: Record<
    string,
    { quantity?: number | null; type?: string | null; start?: string | null }
  >;
};

export function eraMetaFromRemittance(
  remittance: RemittanceEntity,
  parseErrors: string[] = [],
): EraMetaStored {
  const lines: EraMetaStored['lines'] = {};
  for (const l of remittance.lines ?? []) {
    if (l.quantity != null || l.type != null || l.start != null) {
      lines![l.activityId] = {
        quantity: l.quantity ?? null,
        type: l.type ?? null,
        start: l.start ?? null,
      };
    }
  }
  const fromParseError =
    remittance.parseError && !parseErrors.length
      ? remittance.parseError.split('\n').filter(Boolean)
      : parseErrors;
  return { parseErrors: fromParseError, lines };
}

export function applyEraMetaToLines(
  lines: RemitLineEntity[],
  meta: EraMetaStored | null | undefined,
): RemitLineEntity[] {
  if (!meta?.lines) return lines;
  return lines.map((l) => {
    const extra = meta.lines![l.activityId];
    if (!extra) return l;
    return {
      ...l,
      quantity: l.quantity ?? extra.quantity ?? null,
      type: l.type ?? extra.type ?? null,
      start: l.start ?? extra.start ?? null,
    };
  });
}

/** Build agent input from acknowledged claim + saved remittance (doc input JSON). */
export function buildAgentInput(args: {
  mode: AgentMode;
  materialityToleranceAed: number;
  claimSubmission: ClaimSubmissionReference;
  caseRef: CaseReference;
  remittance: RemittanceEntity;
  parseErrors?: string[];
  openExceptionActivityIds?: string[];
  existingExceptions?: ReconExceptionEntity[];
  hasOpenVariance?: boolean;
  eraMeta?: EraMetaStored | null;
}): ReconAgentInput {
  const lines = applyEraMetaToLines(args.remittance.lines ?? [], args.eraMeta);
  const parseErrors =
    args.parseErrors ??
    args.eraMeta?.parseErrors ??
    (args.remittance.parseError
      ? args.remittance.parseError.split('\n').filter(Boolean)
      : []);

  return {
    mode: args.mode,
    materialityToleranceAed: args.materialityToleranceAed,
    claim: {
      claimId: args.claimSubmission.claimId,
      caseId: args.claimSubmission.caseId,
      payerId: args.claimSubmission.payerId,
      submissionStatus: args.claimSubmission.submissionStatus,
      activities: (args.caseRef.serviceLines ?? []).map((s) => ({
        activityId: s.activityId,
        code: s.code,
        netAed: s.netAed,
      })),
    },
    era: {
      remittanceId: args.remittance.id,
      paymentReference: args.remittance.paymentReference,
      dateSettlement: args.remittance.dateSettlement
        ? args.remittance.dateSettlement.toISOString().slice(0, 10)
        : null,
      idPayer: args.remittance.idPayer ?? null,
      parseErrors,
      lines: lines.map((l) => ({
        activityId: l.activityId,
        code: l.code,
        netAed: l.netAed,
        paymentAmountAed: l.paymentAmountAed,
        denialCodeId: l.denialCodeId ?? null,
        adjustmentReason: l.adjustmentReason ?? null,
        quantity: l.quantity ?? null,
        type: l.type ?? null,
        start: l.start ?? null,
        serviceLineId: l.serviceLineId ?? null,
      })),
    },
    openExceptionActivityIds: args.openExceptionActivityIds ?? [],
    existingExceptions: (args.existingExceptions ?? []).map((e) => ({
      kind: e.kind,
      activityId: e.activityId,
      status: e.status,
    })),
    hasOpenVariance: args.hasOpenVariance ?? false,
  };
}

export type ParsedAgentEntities = {
  remittance: RemittanceEntity;
  reconciliation: ReconciliationEntity;
  lines: RemitLineEntity[];
  exceptions: ReconExceptionEntity[];
  variance: VarianceEntity | null;
};

/** Map agent output JSON onto remittance / reconciliation / exception / variance rows. */
export function parseAgentOutput(args: {
  tenantId: string;
  agentOutput: ReconAgentOutput;
  remittance: RemittanceEntity;
  claimSubmission: ClaimSubmissionReference;
  caseRef: CaseReference;
  reconciliation?: ReconciliationEntity;
  existingOpenVariance?: VarianceEntity | null;
  existingExceptions?: ReconExceptionEntity[];
  mode?: AgentMode;
}): ParsedAgentEntities {
  const { agentOutput, remittance, claimSubmission, caseRef, tenantId } = args;
  const now = new Date();
  const lineByActivity = new Map(
    (remittance.lines ?? []).map((l) => [String(l.activityId).trim(), l]),
  );

  const lines: RemitLineEntity[] = agentOutput.lines.map((ol, idx) => {
    const prev = lineByActivity.get(String(ol.activityId).trim());
    const serviceLine = (caseRef.serviceLines ?? []).find(
      (s) => String(s.activityId).trim() === String(ol.activityId).trim(),
    );
    return {
      id: prev?.id ?? `rline-${remittance.id}-${idx}`,
      tenantId,
      remittanceId: remittance.id,
      activityId: ol.activityId,
      code: prev?.code ?? ol.activityId,
      netAed: ol.netAed,
      paymentAmountAed: ol.paymentAmountAed,
      varianceAed: ol.varianceAed,
      denialCodeId: ol.denialCodeId,
      status: ol.status as RemitLineStatus,
      serviceLineId: ol.serviceLineMatched
        ? serviceLine?.id ?? prev?.serviceLineId ?? null
        : prev?.serviceLineId ?? null,
      adjustmentReason: prev?.adjustmentReason ?? null,
      start: prev?.start ?? null,
      type: prev?.type ?? null,
      quantity: prev?.quantity ?? null,
      clinician: prev?.clinician ?? null,
      createdAt: prev?.createdAt ?? now,
    };
  });

  const updatedRemittance: RemittanceEntity = {
    ...remittance,
    lines,
    updatedAt: now,
  };

  const baseRecon: ReconciliationEntity =
    args.reconciliation ??
    ({
      id: randomUUID(),
      tenantId,
      caseId: claimSubmission.caseId,
      claimId: claimSubmission.claimId,
      payerId: claimSubmission.payerId,
      billedAed: 0,
      paidAed: 0,
      varianceAed: 0,
      status: ReconStatus.UNMATCHED,
      postedAt: null,
      remittanceId: remittance.id,
      investigationStatus: InvestigationStatus.NONE,
      createdAt: remittance.createdAt,
      updatedAt: remittance.updatedAt,
    } as ReconciliationEntity);

  const reconciliation: ReconciliationEntity = {
    ...baseRecon,
    billedAed: agentOutput.rollup.billedAed,
    paidAed: agentOutput.rollup.paidAed,
    varianceAed: agentOutput.rollup.varianceAed,
    status: agentOutput.rollup.status as ReconStatus,
    remittanceId: remittance.id,
    investigationStatus: agentOutput.rollup
      .investigationStatus as InvestigationStatus,
    decision: agentOutput.decision,
    confidence: agentOutput.confidence,
    recommendedAction: agentOutput.recommendedAction,
    explanation: agentOutput.explanation,
    citedRuleIds: agentOutput.citedRuleIds,
    humanReviewStatus:
      (args.mode ?? AgentMode.SHADOW) === AgentMode.AUTONOMOUS
        ? null
        : 'pending',
    pendingActions: agentOutput.actions,
    updatedAt: now,
    remittance: updatedRemittance,
  };

  const existingForRecon = (args.existingExceptions ?? []).filter(
    (e) => e.reconciliationId === reconciliation.id,
  );
  const existingByKey = new Map(
    existingForRecon.map((e) => [
      `${e.kind}:${e.activityId ?? ''}`,
      e,
    ]),
  );

  const newFromAgent: ReconExceptionEntity[] = [];
  for (const ex of agentOutput.exceptions) {
    const key = `${ex.kind}:${ex.activityId ?? ''}`;
    const prior = existingByKey.get(key);
    if (prior) continue;
    newFromAgent.push({
      id: `ex-${reconciliation.id}-${ex.kind}-${ex.activityId ?? 'x'}`,
      tenantId,
      reconciliationId: reconciliation.id,
      kind: ex.kind as ReconExceptionKind,
      activityId: ex.activityId ?? '',
      serviceLineId: null,
      remitLineId: null,
      status: (ex.status as ReconExceptionStatus) || ReconExceptionStatus.OPEN,
      resolutionKind: null,
      resolutionNotes: null,
      resolvedById: null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  const exceptions: ReconExceptionEntity[] = [...existingForRecon, ...newFromAgent];

  let variance: VarianceEntity | null = null;
  const vc = agentOutput.actions.varianceCase;
  if (vc) {
    const existing = args.existingOpenVariance;
    variance = {
      id: existing?.id ?? randomUUID(),
      tenantId,
      reconciliationId: reconciliation.id,
      remitLineId: existing?.remitLineId ?? null,
      serviceLineId: existing?.serviceLineId ?? null,
      amountAed: vc.amountAed,
      denialCodeId: vc.denialCodeId,
      reason: vc.reason,
      reasonCode: vc.reasonCode as VarianceReasonCode,
      status: VarianceStatus.INVESTIGATING,
      ownerId: existing?.ownerId ?? null,
      ownerDisplayName: existing?.ownerDisplayName ?? 'system:reconciliation-agent',
      dueAt: existing?.dueAt ?? new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
      resolvedAed: null,
      resolvedAt: null,
      routedToAppeal: existing?.routedToAppeal ?? false,
      appealId: existing?.appealId ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  }

  return {
    remittance: updatedRemittance,
    reconciliation,
    lines,
    exceptions,
    variance,
  };
}

/** Shape exposed to FE / worklist from agent output fields on recon. */
export function agentOutputToApiFields(output: ReconAgentOutput) {
  return {
    decision: output.decision,
    confidence: output.confidence,
    recommended_action: output.recommendedAction,
    recommendedAction: output.recommendedAction,
    explanation: output.explanation,
    cited_rule_ids: output.citedRuleIds,
    citedRuleIds: output.citedRuleIds,
    agentKey: output.agentKey,
    actions: output.actions,
  };
}
