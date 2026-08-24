import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Reference,
} from './base';

export const PROVENANCE_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-provenance';
export const PROVENANCE_PROFILE_VERSION = '1.0.0';

export type FhirProvenance = FhirResourceBase & {
  resourceType: 'Provenance';
  meta?: Meta;
  identifier?: Identifier[];
  target?: Reference[];
  recorded?: string;
  agent?: Array<{ type?: CodeableConcept; who?: Reference }>;
  extension?: Extension[];
};
