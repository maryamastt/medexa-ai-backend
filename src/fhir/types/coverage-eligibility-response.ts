import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Money,
  Period,
  Reference,
} from './base';

export const COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-coverage-eligibility-response';
export const COVERAGE_ELIGIBILITY_RESPONSE_PROFILE_VERSION = '1.0.0';

export type CoverageEligibilityResponseBenefit = {
  type?: CodeableConcept;
  allowedMoney?: Money;
  usedMoney?: Money;
};

export type CoverageEligibilityResponseItem = {
  sequence?: number;
  category?: CodeableConcept;
  productOrService?: CodeableConcept;
  excluded?: boolean;
  name?: string;
  description?: string;
  benefit?: CoverageEligibilityResponseBenefit[];
};

export type CoverageEligibilityResponseInsurance = {
  coverage?: Reference;
  inforce?: boolean;
  benefitPeriod?: Period;
  item?: CoverageEligibilityResponseItem[];
};

export type FhirCoverageEligibilityResponse = FhirResourceBase & {
  resourceType: 'CoverageEligibilityResponse';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  purpose?: string[];
  outcome?: string;
  disposition?: string;
  patient?: Reference;
  created?: string;
  request?: Reference;
  insurer?: Reference;
  insurance?: CoverageEligibilityResponseInsurance[];
  extension?: Extension[];
};
