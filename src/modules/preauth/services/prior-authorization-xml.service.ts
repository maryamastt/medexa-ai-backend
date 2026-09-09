import { UnprocessableEntityException } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { DHPO_DATETIME_PATTERN } from '../../claim-submission/constants/xml.constants';
import { PayerDecision } from '../constants/preauth-enums';

export type ParsedPriorAuthorizationActivity = {
  id: string;
  status: string;
  start?: string;
  end?: string;
  approvedNet: string;
  patientShare: string;
  payerShare: string;
  denialCode: string;
  note: string;
};

export type ParsedPriorAuthorization = {
  priorRequestId: string;
  authorizationNumber: string;
  facilityId: string;
  patientId: string;
  transactionDate: string;
  activities: ParsedPriorAuthorizationActivity[];
  overallDecision: string;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function req(obj: Record<string, unknown> | undefined, path: string): unknown {
  if (!obj || obj[path] === undefined || obj[path] === '') {
    throw new Error(`Missing required element: ${path}`);
  }
  return obj[path];
}

/** Parse official DHA PriorAuthorization response XML. */
export function parsePriorAuthorizationXml(xmlText: string): ParsedPriorAuthorization {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
  });

  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xmlText) as Record<string, unknown>;
  } catch (err) {
    throw new UnprocessableEntityException(
      `Malformed PriorAuthorization XML: ${(err as Error).message}`,
    );
  }

  const root = asRecord(doc.PriorAuthorization);
  if (!root) {
    throw new UnprocessableEntityException('Missing root element PriorAuthorization');
  }

  const header = asRecord(req(root, 'Header') as Record<string, unknown>);
  const txDate = String(req(header!, 'TransactionDate'));
  if (!DHPO_DATETIME_PATTERN.test(txDate)) {
    throw new UnprocessableEntityException(
      `Invalid TransactionDate format: ${txDate}`,
    );
  }

  const auth = asRecord(req(root, 'Authorization') as Record<string, unknown>);
  const priorRequestId = String(req(auth!, 'PriorRequestID'));
  const authorizationNumber = String(req(auth!, 'ID'));
  const facilityId = String(req(auth!, 'FacilityID'));

  const patient = asRecord(req(auth!, 'Patient') as Record<string, unknown>);
  const patientId = String(req(patient!, 'ID'));

  const activities = asArray(auth!.Activity).flatMap((node) => {
    const act = asRecord(node);
    if (!act) return [];
    return [
      {
        id: String(req(act, 'ID')),
        status: String(req(act, 'Status')),
        start: act.Start != null ? String(act.Start) : undefined,
        end: act.End != null ? String(act.End) : undefined,
        approvedNet: String(act.ApprovedNet ?? '0.00'),
        patientShare: String(act.PatientShare ?? '0.00'),
        payerShare: String(act.PayerShare ?? '0.00'),
        denialCode: String(act.DenialCode ?? ''),
        note: String(act.Note ?? ''),
      },
    ];
  });

  if (activities.length === 0) {
    throw new UnprocessableEntityException(
      'PriorAuthorization must contain at least one Activity',
    );
  }

  const overallDecision = deriveOverallDecision(activities.map((a) => a.status));

  return {
    priorRequestId,
    authorizationNumber,
    facilityId,
    patientId,
    transactionDate: txDate,
    activities,
    overallDecision,
  };
}

/** Worst-wins rollup across activity lines (Approved < Partial < Denied). */
export function deriveOverallDecision(statuses: string[]): string {
  const normalized = statuses.map((s) => s.toLowerCase());
  if (normalized.every((s) => s === 'approved')) return PayerDecision.APPROVED;
  if (normalized.every((s) => s === 'denied')) return PayerDecision.DENIED;
  if (normalized.some((s) => s === 'denied') && normalized.some((s) => s === 'approved')) {
    return PayerDecision.PARTIALLY_APPROVED;
  }
  if (normalized.some((s) => s === 'partial')) return PayerDecision.PARTIALLY_APPROVED;
  if (normalized.some((s) => s === 'denied')) return PayerDecision.DENIED;
  return PayerDecision.APPROVED;
}

export function mapActivityEndToExpiresAt(end?: string): string | null {
  if (!end?.trim()) return null;
  // DD/MM/YYYY from payer response
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(end.trim());
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm}-${dd}T23:59:59.000Z`;
}
