import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Period,
  Reference,
} from './base';

export const COVERAGE_ELIGIBILITY_REQUEST_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-coverage-eligibility-request';
export const COVERAGE_ELIGIBILITY_REQUEST_PROFILE_VERSION = '1.0.0';

export type CoverageEligibilityRequestInsurance = {
  focal?: boolean;
  coverage?: Reference;
};

export type CoverageEligibilityRequestItem = {
  sequence: number;
  productOrService?: CodeableConcept;
};

export type FhirCoverageEligibilityRequest = FhirResourceBase & {
  resourceType: 'CoverageEligibilityRequest';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  purpose?: string[];
  patient?: Reference;
  created?: string;
  insurer?: Reference;
  provider?: Reference;
  servicedDate?: string;
  servicedPeriod?: Period;
  insurance?: CoverageEligibilityRequestInsurance[];
  item?: CoverageEligibilityRequestItem[];
  extension?: Extension[];
};
