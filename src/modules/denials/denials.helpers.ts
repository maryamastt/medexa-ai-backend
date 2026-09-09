import { ResubmissionType } from '@prisma/client';
import { DenialFamily } from './denials.enums';

export function categoryForCode(code: string | null | undefined): DenialFamily {
  const u = (code || '').toUpperCase();
  if (u.startsWith('AUTH')) return DenialFamily.AUTH;
  if (u.startsWith('MNEC')) return DenialFamily.MNEC;
  if (u.startsWith('PRCE') || u.startsWith('BENX')) return DenialFamily.BENX;
  return DenialFamily.CODE;
}

/**
 * Format a clean display ID for an appeal (e.g. APL-1003) instead of a raw UUID.
 * Formats appeal display id for UI.
 */
export function formatAppealDisplayId(
  denialOrId: { id?: string; claimId?: string } | string,
  claimId?: string,
): string {
  let cId = '';
  let dId = '';
  if (typeof denialOrId === 'object' && denialOrId !== null) {
    cId = String(denialOrId.claimId || '');
    dId = String(denialOrId.id || '');
  } else {
    dId = String(denialOrId || '');
    cId = String(claimId || '');
  }

  const matches = cId.match(/\d+/g);
  if (matches && matches.length > 0) {
    let num = parseInt(matches[matches.length - 1], 10);
    if (num < 1000) num = 1000 + num;
    return `APL-${num}`;
  }

  const cleanHex = dId.replace(/-/g, '');
  if (cleanHex) {
    try {
      const num = 1000 + (parseInt(cleanHex.slice(0, 6), 16) % 9000);
      return `APL-${num}`;
    } catch {
      // fall through
    }
  }
  return 'APL-1001';
}

/** Patient display name — Nest Patient stores encrypted name; prefer MRN. */
export function patientNameFromCase(
  caseRow: { patient?: { mrn?: string | null } | null } | null | undefined,
): string {
  if (!caseRow?.patient) return '';
  return caseRow.patient.mrn || '';
}

export type DenialFePayload = {
  id: string;
  denial_id: string;
  denial_number: string;
  appeal_id: string;
  claimId: string;
  patientName: string;
  payer: string;
  amountAed: number;
  denialCode: string;
  denialReason: string;
  status: string;
  filedAt: string;
};

export function denialFePayload(input: {
  id: string;
  claimId: string;
  amountAed: { toString(): string } | number | string;
  status: string;
  rootCause?: string | null;
  denialCodeId?: string | null;
  createdAt?: Date | null;
  payer?: { name?: string | null } | null;
  case?: { patient?: { mrn?: string | null } | null } | null;
  appeals?: Array<{ id: string }> | null;
}): DenialFePayload {
  const appeal = input.appeals?.[0];
  const displayId = formatAppealDisplayId(input);
  const patient = patientNameFromCase(input.case);
  const amount =
    typeof input.amountAed === 'number'
      ? input.amountAed
      : parseFloat(String(input.amountAed));

  return {
    id: displayId,
    denial_id: String(input.id),
    denial_number: displayId,
    appeal_id: appeal ? String(appeal.id) : String(input.id),
    claimId: input.claimId,
    patientName: patient || '—',
    payer: input.payer?.name || '—',
    amountAed: Number.isFinite(amount) ? amount : 0,
    denialCode: String(input.denialCodeId || '—'),
    denialReason: input.rootCause || '—',
    status: input.status,
    filedAt: input.createdAt
      ? input.createdAt.toISOString()
      : new Date().toISOString(),
  };
}

/**
 * Determine the eClaimLink Resubmission.Type (Correction vs InternalComplaint)
 * according to DHA regulations and LLD §3.9.3 / §12.J (WP-91 / WP-92):
 * - Correction: Used for administrative, coding, or missing documentation grounds.
 * - InternalComplaint: Used for disputing medical necessity, authorization refusals, or benefit limits.
 */
export function resolveResubmissionType(
  rootCause?: string | null,
  denialCodeId?: string | null,
): ResubmissionType {
  const rc = (rootCause || '').toUpperCase().trim();
  const code = (denialCodeId || '').toUpperCase().trim();

  // 1. Check coding / documentation / clerical errors -> Correction
  if (
    rc === 'CODING' ||
    rc === 'DOCUMENTATION' ||
    rc === 'CODE' ||
    rc === 'DOC' ||
    code.startsWith('CODE') ||
    code.startsWith('DOC') ||
    code.startsWith('DRG')
  ) {
    return ResubmissionType.Correction;
  }

  // 2. Clinical disputes, medical necessity, prior-auth, benefit caps -> InternalComplaint
  return ResubmissionType.InternalComplaint;
}

