import type { Coverage, Payer, Patient } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  COVERAGE_ELIGIBILITY_REQUEST_PROFILE_URL,
  COVERAGE_ELIGIBILITY_REQUEST_PROFILE_VERSION,
  type FhirCoverageEligibilityRequest,
} from '../types/coverage-eligibility-request';
import {
  COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_URL,
  COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_VERSION,
  type FhirCoverageEligibilityResponse,
} from '../types/coverage-eligibility-response';

const ELIGIBILITY_REQUEST_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/coverage-eligibility-request-id`;
const ELIGIBILITY_RESPONSE_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/coverage-eligibility-response-id`;

export type CoverageForEligibilityMapper = Pick<
  Coverage,
  | 'id'
  | 'tenantId'
  | 'patientId'
  | 'memberId'
  | 'status'
  | 'networkStatus'
  | 'planName'
  | 'effectiveFrom'
  | 'effectiveTo'
  | 'referralRequired'
  | 'createdAt'
  | 'updatedAt'
> & {
  payer: Pick<Payer, 'payerCode' | 'name'>;
  patient?: Pick<Patient, 'id'> | null;
  deductibleAed?: { toString(): string } | number | null;
  deductibleRemainingAed?: { toString(): string } | number | null;
};

function isoDate(v: Date | string | null | undefined): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

function decimal(v: { toString(): string } | number | null | undefined): number | undefined {
  if (v == null) return undefined;
  return Number(typeof v === 'number' ? v : v.toString());
}

function coverageStatusToFhir(status: string | null | undefined): string {
  const s = (status ?? '').toUpperCase();
  if (s === 'ACTIVE' || s === 'INFORCE' || s === 'ELIGIBLE') return 'active';
  if (s === 'CANCELLED' || s === 'INACTIVE' || s === 'TERMINATED') return 'cancelled';
  if (s === 'DRAFT') return 'draft';
  return 'active';
}

function coverageOutcome(status: string | null | undefined, networkStatus: string | null | undefined): {
  outcome: string;
  disposition: string;
  inforce: boolean;
} {
  const s = (status ?? '').toUpperCase();
  const n = (networkStatus ?? '').toUpperCase();
  if (s === 'INACTIVE' || s === 'CANCELLED' || s === 'TERMINATED' || s === 'INELIGIBLE') {
    return { outcome: 'complete', disposition: 'INELIGIBLE', inforce: false };
  }
  if (n === 'OUT_OF_NETWORK' || n === 'OUTOFNETWORK') {
    return { outcome: 'partial', disposition: 'AMBIGUOUS', inforce: true };
  }
  if (s === 'PENDING' || s === 'UNKNOWN') {
    return { outcome: 'queued', disposition: 'PENDING', inforce: false };
  }
  return { outcome: 'complete', disposition: 'ELIGIBLE', inforce: true };
}

/**
 * WP-34 — Coverage → FHIR CoverageEligibilityRequest (read-only; no side effects).
 */
export function coverageToEligibilityRequest(
  coverage: CoverageForEligibilityMapper,
): Record<string, unknown> {
  const patientId = coverage.patient?.id ?? coverage.patientId;
  const periodStart = isoDate(coverage.effectiveFrom);
  const periodEnd = isoDate(coverage.effectiveTo);

  const resource: FhirCoverageEligibilityRequest = {
    resourceType: 'CoverageEligibilityRequest',
    id: coverage.id,
    meta: {
      versionId: COVERAGE_ELIGIBILITY_REQUEST_PROFILE_VERSION,
      profile: [COVERAGE_ELIGIBILITY_REQUEST_PROFILE_URL],
    },
    identifier: [
      { system: ELIGIBILITY_REQUEST_ID, value: coverage.id, use: 'usual' },
      { system: idsys.COVERAGE_ID, value: coverage.id, use: 'secondary' },
    ],
    status: coverageStatusToFhir(coverage.status),
    purpose: ['benefits', 'validation'],
    patient: {
      reference: `Patient/${patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: patientId },
    },
    created: coverage.createdAt.toISOString(),
    insurer: {
      identifier: { system: codesys.PAYER, value: coverage.payer.payerCode },
      display: coverage.payer.name,
    },
    servicedDate: periodStart,
    servicedPeriod:
      periodStart || periodEnd
        ? { start: periodStart ?? null, end: periodEnd ?? null }
        : undefined,
    insurance: [
      {
        focal: true,
        coverage: {
          reference: `Coverage/${coverage.id}`,
          identifier: { system: idsys.COVERAGE_ID, value: coverage.id },
        },
      },
    ],
    extension: [tenantExtension(coverage.tenantId)],
  };

  return dump(resource as unknown as Record<string, unknown>);
}

/**
 * WP-34 — Coverage → FHIR CoverageEligibilityResponse (read-only; no side effects).
 */
export function coverageToEligibilityResponse(
  coverage: CoverageForEligibilityMapper,
  options: { requestId?: string } = {},
): Record<string, unknown> {
  const patientId = coverage.patient?.id ?? coverage.patientId;
  const requestId = options.requestId ?? coverage.id;
  const { outcome, disposition, inforce } = coverageOutcome(
    coverage.status,
    coverage.networkStatus,
  );
  const periodStart = isoDate(coverage.effectiveFrom);
  const periodEnd = isoDate(coverage.effectiveTo);
  const deductible = decimal(coverage.deductibleAed);
  const deductibleRemaining = decimal(coverage.deductibleRemainingAed);

  const benefits = [];
  if (deductible != null) {
    benefits.push({
      type: { coding: [{ code: 'deductible', display: 'Deductible' }] },
      allowedMoney: { value: deductible, currency: 'AED' },
      usedMoney:
        deductibleRemaining != null
          ? { value: Math.max(0, deductible - deductibleRemaining), currency: 'AED' }
          : undefined,
    });
  }

  const resource: FhirCoverageEligibilityResponse = {
    resourceType: 'CoverageEligibilityResponse',
    id: coverage.id,
    meta: {
      versionId: COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_VERSION,
      profile: [COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_URL],
    },
    identifier: [
      { system: ELIGIBILITY_RESPONSE_ID, value: coverage.id, use: 'usual' },
      { system: idsys.COVERAGE_ID, value: coverage.id, use: 'secondary' },
    ],
    status: coverageStatusToFhir(coverage.status),
    purpose: ['benefits', 'validation'],
    outcome,
    disposition,
    patient: {
      reference: `Patient/${patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: patientId },
    },
    created: coverage.updatedAt.toISOString(),
    request: {
      reference: `CoverageEligibilityRequest/${requestId}`,
    },
    insurer: {
      identifier: { system: codesys.PAYER, value: coverage.payer.payerCode },
      display: coverage.payer.name,
    },
    insurance: [
      {
        coverage: {
          reference: `Coverage/${coverage.id}`,
          identifier: { system: idsys.COVERAGE_ID, value: coverage.id },
        },
        inforce,
        benefitPeriod:
          periodStart || periodEnd
            ? { start: periodStart ?? null, end: periodEnd ?? null }
            : undefined,
        item: [
          {
            sequence: 1,
            category: {
              coding: [{ code: 'medical', display: coverage.planName ?? 'medical' }],
              text: coverage.planName ?? undefined,
            },
            excluded: !inforce,
            name: coverage.planName ?? undefined,
            benefit: benefits,
          },
        ],
      },
    ],
    extension: [
      tenantExtension(coverage.tenantId),
      {
        url: `${codesys.MEDEXA_NAMESPACE}/StructureDefinition/network-status`,
        valueString: coverage.networkStatus,
      },
      ...(coverage.referralRequired != null
        ? [
            {
              url: `${codesys.MEDEXA_NAMESPACE}/StructureDefinition/referral-required`,
              valueBoolean: coverage.referralRequired,
            },
          ]
        : []),
    ],
  };

  return dump(resource as unknown as Record<string, unknown>);
}
