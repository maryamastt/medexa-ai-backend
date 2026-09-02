import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Money,
  Reference,
} from './base';

export const CLAIM_RESPONSE_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-claim-response';
export const CLAIM_RESPONSE_PROFILE_VERSION = '1.0.0';

export type ClaimResponseError = {
  code?: CodeableConcept;
  expression?: string[];
};

export type ClaimResponseProcessNote = {
  number?: number;
  type?: string;
  text?: string;
};

export type ClaimResponseItemAdjudication = {
  category?: CodeableConcept;
  reason?: CodeableConcept;
  amount?: Money;
};

export type ClaimResponseItem = {
  itemSequence: number;
  noteNumber?: number[];
  adjudication?: ClaimResponseItemAdjudication[];
  extension?: Extension[];
};

export type FhirClaimResponse = FhirResourceBase & {
  resourceType: 'ClaimResponse';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  type?: CodeableConcept;
  use?: string;
  patient?: Reference;
  created?: string;
  insurer?: Reference;
  request?: Reference;
  outcome?: string;
  disposition?: string;
  preAuthRef?: string;
  item?: ClaimResponseItem[];
  error?: ClaimResponseError[];
  processNote?: ClaimResponseProcessNote[];
  total?: Array<{ category?: CodeableConcept; amount?: Money }>;
  extension?: Extension[];
};
