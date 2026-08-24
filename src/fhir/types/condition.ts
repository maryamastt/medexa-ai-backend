import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Reference,
} from './base';

export const CONDITION_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-condition';
export const CONDITION_PROFILE_VERSION = '1.0.0';

export type FhirCondition = FhirResourceBase & {
  resourceType: 'Condition';
  meta?: Meta;
  identifier?: Identifier[];
  clinicalStatus?: CodeableConcept;
  category?: CodeableConcept[];
  code?: CodeableConcept;
  subject?: Reference;
  encounter?: Reference | null;
  extension?: Extension[];
};
