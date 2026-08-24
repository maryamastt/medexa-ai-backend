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

export const COVERAGE_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-coverage';
export const COVERAGE_PROFILE_VERSION = '1.0.0';

export type CoverageClass = {
  type?: CodeableConcept;
  value?: string;
  name?: string;
};

export type FhirCoverage = FhirResourceBase & {
  resourceType: 'Coverage';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  type?: CodeableConcept;
  subscriber?: Reference;
  subscriberId?: string;
  beneficiary?: Reference;
  period?: Period;
  payor?: Reference[];
  class?: CoverageClass[];
  costToBeneficiary?: Array<{ type?: CodeableConcept; valueMoney?: Money }>;
  extension?: Extension[];
};
