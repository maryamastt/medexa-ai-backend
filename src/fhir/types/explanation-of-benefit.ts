import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Money,
  Quantity,
  Reference,
} from './base';

export const EXPLANATION_OF_BENEFIT_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-explanation-of-benefit';
export const EXPLANATION_OF_BENEFIT_PROFILE_VERSION = '1.0.0';

export type ExplanationOfBenefitAdjudication = {
  category?: CodeableConcept;
  reason?: CodeableConcept;
  amount?: Money;
};

export type ExplanationOfBenefitItem = {
  sequence: number;
  productOrService?: CodeableConcept;
  quantity?: Quantity;
  unitPrice?: Money;
  net?: Money;
  adjudication?: ExplanationOfBenefitAdjudication[];
  extension?: Extension[];
};

export type ExplanationOfBenefitTotal = {
  category?: CodeableConcept;
  amount?: Money;
};

export type ExplanationOfBenefitInsurance = {
  focal?: boolean;
  coverage?: Reference;
};

export type FhirExplanationOfBenefit = FhirResourceBase & {
  resourceType: 'ExplanationOfBenefit';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  type?: CodeableConcept;
  use?: string;
  patient?: Reference;
  created?: string;
  insurer?: Reference;
  provider?: Reference;
  outcome?: string;
  disposition?: string;
  claim?: Reference;
  claimResponse?: Reference;
  insurance?: ExplanationOfBenefitInsurance[];
  item?: ExplanationOfBenefitItem[];
  total?: ExplanationOfBenefitTotal[];
  payment?: { amount?: Money; date?: string; identifier?: Identifier };
  extension?: Extension[];
};
