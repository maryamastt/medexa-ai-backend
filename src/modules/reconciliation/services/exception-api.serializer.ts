import {
  CaseReference,
  ReconExceptionEntity,
  RemitLineEntity,
} from '../entities/reconciliation.types';
import {
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
} from '../enums';

const KIND_WIRE: Record<ReconExceptionKind, string> = {
  [ReconExceptionKind.MISSING_REMIT_LINE]: 'MissingRemitLine',
  [ReconExceptionKind.EXTRA_REMIT_LINE]: 'ExtraRemitLine',
  [ReconExceptionKind.AMBIGUOUS_MATCH]: 'AmbiguousMatch',
  [ReconExceptionKind.PARSE_FAILURE]: 'ParseFailure',
};

const STATUS_WIRE: Record<ReconExceptionStatus, string> = {
  [ReconExceptionStatus.OPEN]: 'Open',
  [ReconExceptionStatus.RESOLVED]: 'Resolved',
  [ReconExceptionStatus.DISCARDED]: 'Discarded',
};

const RESOLUTION_WIRE: Record<ReconExceptionResolutionKind, string> = {
  [ReconExceptionResolutionKind.CORRELATED]: 'Correlated',
  [ReconExceptionResolutionKind.UNPAID_ACTIVITY]: 'UnpaidActivity',
  [ReconExceptionResolutionKind.DATA_DISCREPANCY]: 'DataDiscrepancy',
};

export interface ExceptionMismatchContext {
  activity_id: string;
  billed_side: {
    code: string;
    net_aed: number;
    service_line_id: string | null;
  } | null;
  era_side: {
    code: string;
    net_aed: number;
    paid_aed: number;
    remit_line_id: string | null;
    denial_code: string | null;
  } | null;
}

function buildMismatchContext(
  exc: ReconExceptionEntity,
  caseRef?: CaseReference | null,
  remitLines?: RemitLineEntity[],
): ExceptionMismatchContext {
  const serviceLine = (caseRef?.serviceLines ?? []).find(
    (s) =>
      s.id === exc.serviceLineId ||
      s.activityId === exc.activityId ||
      (exc.serviceLineId != null && s.activityId === exc.activityId),
  );
  const remitLine =
    remitLines?.find(
      (l) =>
        l.id === exc.remitLineId ||
        l.activityId === exc.activityId ||
        (exc.remitLineId != null && l.id === exc.remitLineId),
    ) ?? remitLines?.find((l) => l.activityId === exc.activityId);

  return {
    activity_id: exc.activityId,
    billed_side: serviceLine
      ? {
          code: serviceLine.code,
          net_aed: serviceLine.netAed,
          service_line_id: serviceLine.id,
        }
      : null,
    era_side: remitLine
      ? {
          code: remitLine.code,
          net_aed: remitLine.netAed,
          paid_aed: remitLine.paymentAmountAed,
          remit_line_id: remitLine.id,
          denial_code: remitLine.denialCodeId ?? null,
        }
      : null,
  };
}

/** Spec / FE wire shape for ReconException rows (WP-86). */
export function formatExceptionForApi(
  exc: ReconExceptionEntity,
  ctx?: {
    caseRef?: CaseReference | null;
    remitLines?: RemitLineEntity[];
  },
): Record<string, unknown> {
  const mismatch = buildMismatchContext(exc, ctx?.caseRef, ctx?.remitLines);
  return {
    id: exc.id,
    reconciliation: exc.reconciliationId,
    reconciliationId: exc.reconciliationId,
    kind: KIND_WIRE[exc.kind] ?? exc.kind,
    activity_id: exc.activityId,
    service_line: exc.serviceLineId ?? null,
    serviceLineId: exc.serviceLineId ?? null,
    remit_line: exc.remitLineId ?? null,
    remitLineId: exc.remitLineId ?? null,
    status: STATUS_WIRE[exc.status] ?? exc.status,
    resolution_kind: exc.resolutionKind
      ? RESOLUTION_WIRE[exc.resolutionKind] ?? exc.resolutionKind
      : null,
    resolutionKind: exc.resolutionKind
      ? RESOLUTION_WIRE[exc.resolutionKind] ?? exc.resolutionKind
      : null,
    resolution_notes: exc.resolutionNotes ?? null,
    resolutionNotes: exc.resolutionNotes ?? null,
    resolved_by: exc.resolvedById ?? null,
    resolvedById: exc.resolvedById ?? null,
    resolved_at: exc.resolvedAt?.toISOString() ?? null,
    resolvedAt: exc.resolvedAt?.toISOString() ?? null,
    created_at: exc.createdAt.toISOString(),
    createdAt: exc.createdAt.toISOString(),
    updated_at: exc.updatedAt.toISOString(),
    updatedAt: exc.updatedAt.toISOString(),
    mismatch_context: mismatch,
    mismatchContext: mismatch,
  };
}
