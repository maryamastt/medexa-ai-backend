import { Transform } from 'class-transformer';
import { ReconExceptionResolutionKind, VarianceReasonCode, VarianceStatus } from './enums';

/** Map legacy title-case / snake / label reason codes onto Nest enums. */
export function coerceVarianceReasonCode(raw?: string | null): VarianceReasonCode | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/[-_\s]/g, '');
  if (key === 'contractualwriteoff') return VarianceReasonCode.CONTRACTUAL_WRITE_OFF;
  if (key === 'genuineunderpayment') return VarianceReasonCode.GENUINE_UNDERPAYMENT;
  if (key === 'payererror') return VarianceReasonCode.PAYER_ERROR;
  if ((Object.values(VarianceReasonCode) as string[]).includes(raw)) {
    return raw as VarianceReasonCode;
  }
  return undefined;
}

export function coerceVarianceResolution(raw?: string | null): VarianceStatus | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/[-_\s]/g, '');
  if (key === 'recovered') return VarianceStatus.RECOVERED;
  if (key === 'writtenoff') return VarianceStatus.WRITTEN_OFF;
  return undefined;
}

export const TransformReasonCode = () =>
  Transform(({ obj, value }) =>
    coerceVarianceReasonCode(value ?? obj.reasonCode ?? obj.reason_code ?? obj.variance_reason ?? obj.varianceReason),
  );

export const TransformResolution = () =>
  Transform(({ obj, value }) =>
    coerceVarianceResolution(value ?? obj.resolution ?? obj.outcome),
  );

export function coerceResolutionKind(raw?: string | null): ReconExceptionResolutionKind | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/[-_\s]/g, '');
  if (key === 'correlated') return ReconExceptionResolutionKind.CORRELATED;
  if (key === 'unpaidactivity') return ReconExceptionResolutionKind.UNPAID_ACTIVITY;
  if (key === 'datadiscrepancy') return ReconExceptionResolutionKind.DATA_DISCREPANCY;
  if ((Object.values(ReconExceptionResolutionKind) as string[]).includes(raw)) {
    return raw as ReconExceptionResolutionKind;
  }
  return undefined;
}

export const TransformResolutionKind = () =>
  Transform(({ obj, value }) =>
    coerceResolutionKind(value ?? obj.resolutionKind ?? obj.resolution_kind),
  );

export const firstPresent = (...vals: unknown[]) => vals.find((v) => v !== undefined && v !== null);

