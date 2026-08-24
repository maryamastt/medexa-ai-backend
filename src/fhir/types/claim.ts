import type {
  CodeableConcept,
  FhirResourceBase,
  Identifier,
  Meta,
  Money,
  Period,
  Quantity,
  Reference,
} from './base';

export const CLAIM_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-claim';
export const CLAIM_PROFILE_VERSION = '1.0.0';

/** ONE Claim type — use = claim | preauthorization (WP-35). */
export type ClaimUse = 'claim' | 'preauthorization';

export type ClaimDiagnosis = {
  sequence: number;
  diagnosisReference?: Reference;
  type?: CodeableConcept[];
};

export type ClaimInsurance = {
  sequence: number;
  focal: boolean;
  coverage: Reference;
};

export type ClaimProcedure = {
  sequence: number;
  procedureReference?: Reference;
};

export type ClaimSupportingInfo = {
  sequence: number;
  category?: CodeableConcept;
  code?: CodeableConcept;
  valueString?: string | null;
};

export type ClaimItem = {
  sequence: number;
  productOrService?: CodeableConcept;
  procedureSequence?: number[];
  informationSequence?: number[];
  encounter?: Reference[];
  quantity?: Quantity;
  unitPrice?: Money | null;
  net?: Money;
};

export type FhirClaim = FhirResourceBase & {
  resourceType: 'Claim';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  type?: CodeableConcept;
  use: ClaimUse;
  patient?: Reference;
  created?: string;
  insurer?: Reference;
  billablePeriod?: Period | null;
  total?: Money | null;
  diagnosis?: ClaimDiagnosis[];
  procedure?: ClaimProcedure[];
  insurance?: ClaimInsurance[];
  supportingInfo?: ClaimSupportingInfo[];
  item?: ClaimItem[];
};
