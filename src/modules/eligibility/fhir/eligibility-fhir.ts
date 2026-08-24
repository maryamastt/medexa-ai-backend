import { randomUUID } from 'crypto';
import { EligibilityCheckDecision, EligibilityOutcome, NetworkStatus } from '../eligibility.types';

export type FhirResource = Record<string, unknown>;

export interface FhirBenefitInput {
  category: string;
  covered: boolean;
  copayAed?: string | null;
  coinsurancePct?: string | null;
  limitAed?: string | null;
  remainingAed?: string | null;
  note?: string | null;
}

const PROFILE_VERSION = '1.0.0';
const BASE = 'https://medexa.ae/fhir/StructureDefinition';

export function buildCoverageEligibilityRequest(input: {
  patientFhirId: string; coverageFhirId: string; visitId: string; department: string;
  serviceDate: string; facilityId: string; items: Array<{ code: string; display: string }>;
  fhirId?: string;
}): FhirResource {
  return {
    resourceType: 'CoverageEligibilityRequest', id: input.fhirId ?? randomUUID(),
    meta: { profile: [`${BASE}/CoverageEligibilityRequest|${PROFILE_VERSION}`] },
    status: 'active', purpose: ['benefits', 'validation'],
    patient: { reference: `Patient/${input.patientFhirId}` },
    insurance: [{ focal: true, coverage: { reference: `Coverage/${input.coverageFhirId}` } }],
    extension: [extension('visit-id', input.visitId), extension('department', input.department)],
    servicedDate: input.serviceDate,
    provider: { identifier: { value: input.facilityId } },
    item: input.items.filter((item) => item.code).map((item, index) => ({
      sequence: index + 1,
      productOrService: { coding: [{ system: 'CPT', code: item.code, display: item.display || item.code }] },
    })),
  };
}

export function buildCoverageEligibilityResponse(input: {
  requestFhirId: string | null; visitId: string; department: string; outcome: EligibilityOutcome;
  patientFhirId?: string; coverageFhirId?: string | null; networkStatus?: NetworkStatus;
  authRequired?: boolean | null; referralRequired?: boolean | null;
  effectiveFrom?: string | null; effectiveTo?: string | null;
  deductibleAed?: string | null; deductibleRemainingAed?: string | null;
  checks: EligibilityCheckDecision[]; benefits: FhirBenefitInput[]; verificationMethod: string;
  fhirId?: string;
}): FhirResource {
  const insurance: Record<string, unknown> = { inforce: input.outcome === EligibilityOutcome.ELIGIBLE };
  if (input.coverageFhirId) insurance.coverage = { reference: `Coverage/${input.coverageFhirId}` };
  if (input.effectiveFrom || input.effectiveTo) {
    insurance.benefitPeriod = { ...(input.effectiveFrom ? { start: input.effectiveFrom } : {}), ...(input.effectiveTo ? { end: input.effectiveTo } : {}) };
  }
  if (input.benefits.length) insurance.item = input.benefits.map((benefit, index) => benefitItem(benefit, index + 1));
  const extensions: Array<Record<string, unknown>> = [
    extension('visit-id', input.visitId), extension('department', input.department),
    extension('eligibility-outcome', input.outcome),
    extension('network-status', input.networkStatus ?? NetworkStatus.UNKNOWN),
    extension('verification-method', input.verificationMethod),
    ...input.checks.map((check) => ({
      url: `${BASE}/eligibility-check`,
      extension: [
        extensionValue('type', check.type), extensionValue('result', check.result),
        extensionValue('detail', check.failureReason ?? check.rule), extensionValue('ruleId', ''),
      ],
    })),
  ];
  if (input.authRequired !== null && input.authRequired !== undefined) extensions.push(booleanExtension('auth-required', input.authRequired));
  if (input.referralRequired !== null && input.referralRequired !== undefined) extensions.push(booleanExtension('referral-required', input.referralRequired));
  if (input.deductibleAed !== null && input.deductibleAed !== undefined) extensions.push(extension('deductible-aed', input.deductibleAed));
  if (input.deductibleRemainingAed !== null && input.deductibleRemainingAed !== undefined) extensions.push(extension('deductible-remaining-aed', input.deductibleRemainingAed));
  return {
    resourceType: 'CoverageEligibilityResponse', id: input.fhirId ?? randomUUID(),
    meta: { profile: [`${BASE}/CoverageEligibilityResponse|${PROFILE_VERSION}`] },
    status: 'active', purpose: ['benefits', 'validation'], outcome: fhirOutcome(input.outcome),
    disposition: input.outcome, insurance: [insurance], extension: extensions,
    ...(input.patientFhirId ? { patient: { reference: `Patient/${input.patientFhirId}` } } : {}),
    ...(input.requestFhirId ? { request: { reference: `CoverageEligibilityRequest/${input.requestFhirId}` } } : {}),
  };
}

export function validateEligibilityFhir(resource: FhirResource): string[] {
  const issues: string[] = [];
  if (!resource.resourceType) issues.push('resourceType');
  if (!resource.id) issues.push('id');
  if (!Array.isArray(resource.purpose)) issues.push('purpose');
  if (!['CoverageEligibilityRequest', 'CoverageEligibilityResponse'].includes(String(resource.resourceType))) issues.push('resourceType.unsupported');
  return issues;
}

function benefitItem(value: FhirBenefitInput, sequence: number): Record<string, unknown> {
  const exts: Array<Record<string, unknown>> = [booleanExtension('benefit-covered', value.covered)];
  const strings: Array<[string, string | null | undefined]> = [
    ['copay-aed', value.copayAed], ['coinsurance-pct', value.coinsurancePct],
    ['limit-aed', value.limitAed], ['remaining-aed', value.remainingAed], ['benefit-note', value.note],
  ];
  strings.forEach(([key, item]) => { if (item !== null && item !== undefined) exts.push(extension(key, item)); });
  return { sequence, category: { coding: [{ code: value.category, display: value.category }] }, excluded: !value.covered, extension: exts };
}

function extension(name: string, value: string): Record<string, unknown> {
  return { url: `${BASE}/${name}`, valueString: value };
}

function booleanExtension(name: string, value: boolean): Record<string, unknown> {
  return { url: `${BASE}/${name}`, valueBoolean: value };
}

function extensionValue(name: string, value: string): Record<string, unknown> {
  return { url: name, valueString: value };
}

function fhirOutcome(outcome: EligibilityOutcome): string {
  if (outcome === EligibilityOutcome.PENDING) return 'queued';
  if (outcome === EligibilityOutcome.AMBIGUOUS) return 'partial';
  return 'complete';
}
