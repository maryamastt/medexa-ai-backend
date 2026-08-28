import type { Payer, Reconciliation, Remittance } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  EXPLANATION_OF_BENEFIT_PROFILE_URL,
  EXPLANATION_OF_BENEFIT_PROFILE_VERSION,
  type FhirExplanationOfBenefit,
} from '../types/explanation-of-benefit';

const EOB_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/explanation-of-benefit-id`;
const RECONCILIATION_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/reconciliation-id`;
const REMITTANCE_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/remittance-id`;
const CLAIM_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/claim-id`;

export type RemitLineForEob = {
  id: string;
  activityId: string;
  code: string;
  netAed: { toString(): string } | number;
  paymentAmountAed: { toString(): string } | number;
  varianceAed: { toString(): string } | number;
  denialCodeId: string | null;
  status: string;
  adjustmentReason: string | null;
};

export type RemittanceForEob = Pick<
  Remittance,
  | 'id'
  | 'paymentReference'
  | 'transactionReference'
  | 'dateSettlement'
  | 'claimSubmissionId'
> & {
  lines?: RemitLineForEob[];
};

export type ReconciliationForEobMapper = Pick<
  Reconciliation,
  | 'id'
  | 'tenantId'
  | 'caseId'
  | 'claimId'
  | 'status'
  | 'postedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  payer: Pick<Payer, 'payerCode' | 'name'>;
  remittance?: RemittanceForEob | null;
  patientId?: string | null;
  coverageId?: string | null;
  billedAed: { toString(): string } | number;
  paidAed: { toString(): string } | number;
  varianceAed: { toString(): string } | number;
};

function money(v: { toString(): string } | number): { value: number; currency: string } {
  return {
    value: Number(typeof v === 'number' ? v : v.toString()),
    currency: 'AED',
  };
}

function eobOutcome(status: string): string {
  const s = status.toUpperCase();
  if (s === 'MATCHED' || s === 'POSTED' || s === 'CLOSED') return 'complete';
  if (s === 'PARTIAL' || s === 'VARIANCE') return 'partial';
  if (s === 'DENIED' || s === 'ERROR') return 'error';
  return 'queued';
}

function eobStatus(status: string): string {
  const s = status.toUpperCase();
  if (s === 'CANCELLED' || s === 'VOID') return 'cancelled';
  if (s === 'DRAFT') return 'draft';
  return 'active';
}

/**
 * WP-38 — Reconciliation + remittance → FHIR ExplanationOfBenefit
 * including line-item reconciliation (read-only; no side effects).
 */
export function reconciliationToExplanationOfBenefit(
  recon: ReconciliationForEobMapper,
): Record<string, unknown> {
  const patientId = recon.patientId ?? recon.caseId;
  const lines = recon.remittance?.lines ?? [];
  const created =
    recon.postedAt?.toISOString() ??
    recon.updatedAt.toISOString();

  const items =
    lines.length > 0
      ? lines.map((line, idx) => ({
          sequence: idx + 1,
          productOrService: {
            coding: [
              {
                system: codesys.CPT,
                code: line.code,
                display: line.activityId,
              },
            ],
            text: line.activityId,
          },
          net: money(line.netAed),
          adjudication: [
            {
              category: { coding: [{ code: 'submitted', display: 'Submitted' }] },
              amount: money(line.netAed),
            },
            {
              category: { coding: [{ code: 'benefit', display: 'Benefit' }] },
              amount: money(line.paymentAmountAed),
            },
            {
              category: { coding: [{ code: 'deduction', display: 'Variance' }] },
              reason: line.denialCodeId
                ? {
                    coding: [
                      {
                        system: `${codesys.MEDEXA_NAMESPACE}/CodeSystem/denial-code`,
                        code: line.denialCodeId,
                      },
                    ],
                    text: line.adjustmentReason ?? undefined,
                  }
                : line.adjustmentReason
                  ? { text: line.adjustmentReason }
                  : undefined,
              amount: money(line.varianceAed),
            },
          ],
          extension: [
            {
              url: `${codesys.MEDEXA_NAMESPACE}/StructureDefinition/remit-line-status`,
              valueString: line.status,
            },
          ],
        }))
      : [
          {
            sequence: 1,
            productOrService: {
              coding: [{ code: 'claim', display: 'Claim total' }],
              text: recon.claimId,
            },
            net: money(recon.billedAed),
            adjudication: [
              {
                category: { coding: [{ code: 'submitted', display: 'Submitted' }] },
                amount: money(recon.billedAed),
              },
              {
                category: { coding: [{ code: 'benefit', display: 'Benefit' }] },
                amount: money(recon.paidAed),
              },
              {
                category: { coding: [{ code: 'deduction', display: 'Variance' }] },
                amount: money(recon.varianceAed),
              },
            ],
          },
        ];

  const resource: FhirExplanationOfBenefit = {
    resourceType: 'ExplanationOfBenefit',
    id: recon.id,
    meta: {
      versionId: EXPLANATION_OF_BENEFIT_PROFILE_VERSION,
      profile: [EXPLANATION_OF_BENEFIT_PROFILE_URL],
    },
    identifier: [
      { system: EOB_ID, value: recon.id, use: 'usual' },
      { system: RECONCILIATION_ID, value: recon.id, use: 'secondary' },
      { system: CLAIM_ID, value: recon.claimId, use: 'official' },
      ...(recon.remittance
        ? [
            {
              system: REMITTANCE_ID,
              value: recon.remittance.id,
              use: 'secondary' as const,
            },
          ]
        : []),
    ],
    status: eobStatus(recon.status),
    type: {
      coding: [{ system: codesys.CLAIM_TYPE, code: 'professional' }],
    },
    use: 'claim',
    patient: {
      reference: `Patient/${patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: patientId },
    },
    created,
    insurer: {
      identifier: { system: codesys.PAYER, value: recon.payer.payerCode },
      display: recon.payer.name,
    },
    outcome: eobOutcome(recon.status),
    disposition: recon.status,
    claim: {
      reference: `Claim/${recon.caseId}`,
      identifier: { system: CLAIM_ID, value: recon.claimId },
    },
    insurance: recon.coverageId
      ? [
          {
            focal: true,
            coverage: {
              reference: `Coverage/${recon.coverageId}`,
              identifier: { system: idsys.COVERAGE_ID, value: recon.coverageId },
            },
          },
        ]
      : [
          {
            focal: true,
            coverage: {
              display: 'Coverage',
            },
          },
        ],
    item: items,
    total: [
      {
        category: { coding: [{ code: 'submitted', display: 'Billed' }] },
        amount: money(recon.billedAed),
      },
      {
        category: { coding: [{ code: 'benefit', display: 'Paid' }] },
        amount: money(recon.paidAed),
      },
      {
        category: { coding: [{ code: 'deduction', display: 'Variance' }] },
        amount: money(recon.varianceAed),
      },
    ],
    payment: recon.remittance
      ? {
          amount: money(recon.paidAed),
          date: recon.remittance.dateSettlement.toISOString().slice(0, 10),
          identifier: {
            system: REMITTANCE_ID,
            value: recon.remittance.paymentReference,
          },
        }
      : undefined,
    extension: [tenantExtension(recon.tenantId)],
  };

  return dump(resource as unknown as Record<string, unknown>);
}
