import type { FieldError } from './errors';
import { EMIRATES_ID, MEMBER_ID, MRN } from '../constants/identifier-systems';
import { ICD10_CM } from '../constants/code-systems';

type Invariant = (resource: Record<string, unknown>) => FieldError[];

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry),
      )
    : [];
}

export const patientHasIdentifyingIdentifier: Invariant = (resource) => {
  const identifiers = records(resource.identifier) as Array<{ system?: string; value?: string }>;
  const systems = new Set(identifiers.filter((i) => i.value).map((i) => i.system));
  if (!systems.has(EMIRATES_ID) && !systems.has(MRN)) {
    return [
      {
        path: 'identifier',
        message: 'Patient must carry at least one of Emirates ID or MRN as a valued identifier.',
        code: 'pat-1',
      },
    ];
  }
  return [];
};

export const patientIdentifiersUniqueBySystem: Invariant = (resource) => {
  const identifiers = records(resource.identifier) as Array<{ system?: string }>;
  const seen = new Set<string>();
  const errors: FieldError[] = [];
  for (const ident of identifiers) {
    if (!ident.system) continue;
    if (seen.has(ident.system)) {
      errors.push({
        path: 'identifier',
        message: `Duplicate identifier system '${ident.system}'.`,
        code: 'pat-2',
      });
    }
    seen.add(ident.system);
  }
  return errors;
};

export const coverageHasMemberIdentifier: Invariant = (resource) => {
  const identifiers = records(resource.identifier) as Array<{ system?: string; value?: string }>;
  if (!identifiers.some((i) => i.system === MEMBER_ID && i.value)) {
    return [
      {
        path: 'identifier',
        message: 'Coverage must carry a valued member-id identifier.',
        code: 'cov-1',
      },
    ];
  }
  return [];
};

export const coverageHasPayor: Invariant = (resource) => {
  const payors = Array.isArray(resource.payor) ? resource.payor : [];
  if (!payors?.length) {
    return [{ path: 'payor', message: 'Coverage must reference at least one payor.', code: 'cov-2' }];
  }
  return [];
};

export const conditionCodeHasIcd10: Invariant = (resource) => {
  const code = resource.code && typeof resource.code === 'object' && !Array.isArray(resource.code)
    ? (resource.code as { coding?: unknown })
    : {};
  const coding = records(code.coding) as Array<{ system?: string; code?: string }>;
  if (!coding.some((c) => c.system === ICD10_CM && c.code)) {
    return [
      {
        path: 'code',
        message: 'Condition.code must carry at least one coding on the ICD-10-CM system.',
        code: 'cond-1',
      },
    ];
  }
  return [];
};

export const conditionCategoryEncounterDiagnosis: Invariant = (resource) => {
  const categories = records(resource.category);
  const codes = new Set(
    categories.flatMap((category) =>
      records(category.coding).map((coding) => coding.code),
    ),
  );
  if (!codes.has('encounter-diagnosis')) {
    return [
      {
        path: 'category',
        message: "Condition.category must include 'encounter-diagnosis'.",
        code: 'cond-2',
      },
    ];
  }
  return [];
};

export const procedureCodeHasCoding: Invariant = (resource) => {
  const code = resource.code && typeof resource.code === 'object' && !Array.isArray(resource.code)
    ? (resource.code as { coding?: unknown })
    : {};
  const coding = records(code.coding) as Array<{ code?: string }>;
  if (!coding.some((c) => c.code)) {
    return [
      { path: 'code', message: 'Procedure.code must carry at least one coding.', code: 'proc-1' },
    ];
  }
  return [];
};

export const claimHasFocalInsurance: Invariant = (resource) => {
  const insurance = records(resource.insurance);
  const focal = insurance.filter((i) => {
    if (!i.focal) return false;
    const cov = i.coverage as { reference?: string; identifier?: unknown } | undefined;
    return Boolean(cov?.reference || cov?.identifier);
  });
  if (focal.length !== 1) {
    return [
      {
        path: 'insurance',
        message: 'Claim.insurance must contain exactly one focal Coverage reference.',
        code: 'claim-1',
      },
    ];
  }
  return [];
};

export const claimHasDiagnosis: Invariant = (resource) => {
  if (!Array.isArray(resource.diagnosis) || !resource.diagnosis.length) {
    return [
      {
        path: 'diagnosis',
        message: 'Claim must reference at least one diagnosis.',
        code: 'claim-2',
      },
    ];
  }
  return [];
};

export const claimHasItem: Invariant = (resource) => {
  if (!Array.isArray(resource.item) || !resource.item.length) {
    return [
      { path: 'item', message: 'Claim must contain at least one line item.', code: 'claim-3' },
    ];
  }
  return [];
};

export const claimUseAllowed: Invariant = (resource) => {
  const use = resource.use;
  if (use !== 'claim' && use !== 'preauthorization') {
    return [
      {
        path: 'use',
        message: "Claim.use must be 'claim' or 'preauthorization'.",
        code: 'claim-use',
      },
    ];
  }
  return [];
};

export const auditEventHasAgent: Invariant = (resource) => {
  if (!Array.isArray(resource.agent) || !resource.agent.length) {
    return [
      { path: 'agent', message: 'AuditEvent must carry at least one agent.', code: 'audit-1' },
    ];
  }
  return [];
};

export const provenanceHasTarget: Invariant = (resource) => {
  if (!Array.isArray(resource.target) || !resource.target.length) {
    return [
      { path: 'target', message: 'Provenance must have at least one target.', code: 'prov-1' },
    ];
  }
  return [];
};

export const provenanceHasAgent: Invariant = (resource) => {
  if (!Array.isArray(resource.agent) || !resource.agent.length) {
    return [
      { path: 'agent', message: 'Provenance must carry at least one agent.', code: 'prov-2' },
    ];
  }
  return [];
};

/** WP-34 — CoverageEligibilityRequest must reference focal Coverage. */
export const eligibilityRequestHasFocalInsurance: Invariant = (resource) => {
  const insurance = (resource.insurance as Array<Record<string, unknown>>) ?? [];
  const focal = insurance.filter((i) => {
    if (!i.focal) return false;
    const cov = i.coverage as { reference?: string; identifier?: unknown } | undefined;
    return Boolean(cov?.reference || cov?.identifier);
  });
  if (focal.length !== 1) {
    return [
      {
        path: 'insurance',
        message:
          'CoverageEligibilityRequest.insurance must contain exactly one focal Coverage reference.',
        code: 'cer-1',
      },
    ];
  }
  return [];
};

/** WP-34 — CoverageEligibilityResponse must carry at least one insurance entry. */
export const eligibilityResponseHasInsurance: Invariant = (resource) => {
  if (!(resource.insurance as unknown[])?.length) {
    return [
      {
        path: 'insurance',
        message: 'CoverageEligibilityResponse must carry at least one insurance entry.',
        code: 'cers-1',
      },
    ];
  }
  return [];
};

/** WP-36 — ClaimResponse.outcome must be a FHIR financial-resource outcome. */
export const claimResponseOutcomeAllowed: Invariant = (resource) => {
  const allowed = new Set(['queued', 'complete', 'error', 'partial']);
  if (!allowed.has(String(resource.outcome))) {
    return [
      {
        path: 'outcome',
        message: "ClaimResponse.outcome must be 'queued'|'complete'|'error'|'partial'.",
        code: 'cr-1',
      },
    ];
  }
  return [];
};

/** WP-38 — ExplanationOfBenefit must include line-item reconciliation. */
export const explanationOfBenefitHasItem: Invariant = (resource) => {
  if (!(resource.item as unknown[])?.length) {
    return [
      {
        path: 'item',
        message: 'ExplanationOfBenefit must contain at least one line item.',
        code: 'eob-1',
      },
    ];
  }
  return [];
};

export const explanationOfBenefitHasInsurance: Invariant = (resource) => {
  if (!(resource.insurance as unknown[])?.length) {
    return [
      {
        path: 'insurance',
        message: 'ExplanationOfBenefit must carry at least one insurance entry.',
        code: 'eob-2',
      },
    ];
  }
  return [];
};

export const INVARIANTS: Record<string, Invariant[]> = {
  Patient: [patientHasIdentifyingIdentifier, patientIdentifiersUniqueBySystem],
  Coverage: [coverageHasMemberIdentifier, coverageHasPayor],
  Condition: [conditionCodeHasIcd10, conditionCategoryEncounterDiagnosis],
  Procedure: [procedureCodeHasCoding],
  Claim: [claimUseAllowed, claimHasFocalInsurance, claimHasDiagnosis, claimHasItem],
  AuditEvent: [auditEventHasAgent],
  Provenance: [provenanceHasTarget, provenanceHasAgent],
  Encounter: [],
  CoverageEligibilityRequest: [eligibilityRequestHasFocalInsurance],
  CoverageEligibilityResponse: [eligibilityResponseHasInsurance],
  ClaimResponse: [claimResponseOutcomeAllowed],
  ExplanationOfBenefit: [explanationOfBenefitHasItem, explanationOfBenefitHasInsurance],
};
