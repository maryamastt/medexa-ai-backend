import {
  InvestigationStatus,
  ReconStatus,
  VarianceStatus,
} from '../enums';

export type ReconNextAction =
  | 'INVESTIGATE'
  | 'POST_PAYMENT'
  | 'FLAG_VARIANCE'
  | 'RESOLVE_VARIANCE'
  | 'IN_DENIALS'
  | 'REMITTANCE_DISPUTE'
  | 'POSTED'
  | 'TERMINAL_RECOVERED'
  | 'TERMINAL_WRITTEN_OFF';

const IN_FLIGHT_DENIAL = new Set([
  'open',
  'in_appeal',
  'pending',
  'draft',
  'submitted',
  'escalated',
]);

export function denialInFlightForRecon(status: string | null | undefined): boolean {
  if (!status) return false;
  return IN_FLIGHT_DENIAL.has(status.toLowerCase());
}

export function mapAppealStatusToWorklist(
  denialStatus: string | null | undefined,
  appealStatus?: string | null,
): string | null {
  const s = String(appealStatus ?? denialStatus ?? '').toUpperCase();
  if (!s) return null;
  if (s === 'WON') return 'won';
  if (s === 'LOST') return 'lost';
  if (s === 'WRITTEN_OFF') return 'written_off';
  if (['PENDING', 'DRAFT', 'SUBMITTED', 'ESCALATED', 'OPEN'].includes(s)) {
    return 'in_appeal';
  }
  return null;
}

export function deriveReconNextAction(input: {
  postedAt?: Date | null;
  openExceptionCount: number;
  investigationStatus: InvestigationStatus | string;
  rollupStatus: ReconStatus | string;
  varianceStatus?: VarianceStatus | string | null;
  denialStatus?: string | null;
  denialCaseId?: string | null;
  routedToAppeal?: boolean;
  hasShortfallLines: boolean;
  dataIssueFlag?: boolean;
}): ReconNextAction {
  if (input.postedAt) return 'POSTED';

  const denial = (input.denialStatus ?? '').toLowerCase();
  if (input.varianceStatus === VarianceStatus.RECOVERED || denial === 'won') {
    return 'TERMINAL_RECOVERED';
  }
  if (
    input.varianceStatus === VarianceStatus.WRITTEN_OFF ||
    denial === 'lost' ||
    denial === 'written_off'
  ) {
    return 'TERMINAL_WRITTEN_OFF';
  }

  const invOpen =
    input.investigationStatus === InvestigationStatus.OPEN ||
    String(input.investigationStatus).toUpperCase() === 'OPEN' ||
    input.openExceptionCount > 0;
  if (invOpen) return 'INVESTIGATE';

  if (input.dataIssueFlag) return 'REMITTANCE_DISPUTE';

  const hasDenialCase = Boolean(input.denialCaseId?.trim());

  if (
    hasDenialCase &&
    input.routedToAppeal &&
    denialInFlightForRecon(input.denialStatus)
  ) {
    return 'IN_DENIALS';
  }

  if (input.varianceStatus === VarianceStatus.INVESTIGATING) {
    if (hasDenialCase && input.routedToAppeal) return 'IN_DENIALS';
    return 'RESOLVE_VARIANCE';
  }

  const rollup = String(input.rollupStatus).toUpperCase();
  if (
    input.hasShortfallLines &&
    (rollup === ReconStatus.UNDERPAID || rollup === ReconStatus.SHORT_PAID)
  ) {
    return 'FLAG_VARIANCE';
  }

  return 'POST_PAYMENT';
}
