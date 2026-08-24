import type { Coverage, Payer, Tpa } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  COVERAGE_PROFILE_URL,
  COVERAGE_PROFILE_VERSION,
  type FhirCoverage,
} from '../types/coverage';

export type CoverageRow = Pick<
  Coverage,
  | 'id'
  | 'tenantId'
  | 'payerId'
  | 'tpaId'
  | 'memberId'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
> & {
  payer: Pick<Payer, 'payerCode' | 'name'>;
  tpa?: Pick<Tpa, 'tpaCode' | 'name'> | null;
  /** Optional LLD fields not always present on Nest Coverage. */
  planName?: string | null;
  policyNumber?: string | null;
  effectiveFrom?: Date | string | null;
  effectiveTo?: Date | string | null;
  patientId?: string | null;
};

function isoDate(v: Date | string | null | undefined): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** WP-33 — coverage (+ payer/tpa) → FHIR Coverage. */
export function coverageToFhir(
  coverage: CoverageRow,
  patientId?: string | null,
): Record<string, unknown> {
  const identifiers = [
    { system: idsys.COVERAGE_ID, value: coverage.id, use: 'usual' },
  ];
  if (coverage.memberId) {
    identifiers.push({
      system: idsys.MEMBER_ID,
      value: coverage.memberId,
      use: 'official',
    });
  }
  if (coverage.policyNumber) {
    identifiers.push({
      system: idsys.POLICY_NUMBER,
      value: coverage.policyNumber,
      use: 'secondary',
    });
  }

  const payors = [
    {
      type: 'Payer',
      identifier: { system: codesys.PAYER, value: coverage.payer.payerCode },
      display: coverage.payer.name,
    },
  ];
  if (coverage.tpa) {
    payors.push({
      type: 'Tpa',
      identifier: { system: codesys.TPA, value: coverage.tpa.tpaCode },
      display: coverage.tpa.name,
    });
  }

  const classes = [];
  if (coverage.planName) {
    classes.push({ type: { text: 'plan' }, value: coverage.planName });
  }

  const pid = patientId ?? coverage.patientId;
  const patientRef = pid
    ? {
        reference: `Patient/${pid}`,
        identifier: { system: idsys.PATIENT_ID, value: pid },
      }
    : undefined;

  const periodStart = isoDate(coverage.effectiveFrom);
  const periodEnd = isoDate(coverage.effectiveTo);

  const resource: FhirCoverage = {
    resourceType: 'Coverage',
    id: coverage.id,
    meta: { versionId: COVERAGE_PROFILE_VERSION, profile: [COVERAGE_PROFILE_URL] },
    identifier: identifiers,
    status: 'active',
    subscriber: patientRef,
    subscriberId: coverage.memberId ?? undefined,
    beneficiary: patientRef,
    period:
      periodStart || periodEnd
        ? { start: periodStart ?? null, end: periodEnd ?? null }
        : undefined,
    payor: payors,
    class: classes,
    extension: [tenantExtension(coverage.tenantId)],
  };
  return dump(resource as unknown as Record<string, unknown>);
}

export function fhirToCoverageFields(
  resource: Record<string, unknown>,
  tenantId: string,
): {
  tenantId: string;
  id?: string;
  memberId: string | null;
  policyNumber?: string | null;
  planName?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
} {
  const identifiers = (resource.identifier as Array<{ system?: string; value?: string }>) ?? [];
  const memberId =
    identifiers.find((i) => i.system === idsys.MEMBER_ID)?.value ?? null;
  const policyNumber =
    identifiers.find((i) => i.system === idsys.POLICY_NUMBER)?.value ?? null;
  const classes = (resource.class as Array<{ type?: { text?: string }; value?: string }>) ?? [];
  const planName = classes.find((c) => c.type?.text === 'plan')?.value ?? null;
  const period = (resource.period as { start?: string; end?: string }) ?? {};
  return {
    tenantId,
    id: resource.id as string | undefined,
    memberId,
    policyNumber,
    planName,
    effectiveFrom: period.start ?? null,
    effectiveTo: period.end ?? null,
  };
}
