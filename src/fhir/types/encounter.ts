import type {
  CodeableConcept,
  Coding,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Period,
  Reference,
} from './base';

export const ENCOUNTER_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-encounter';
export const ENCOUNTER_PROFILE_VERSION = '1.0.0';

export type EncounterParticipant = {
  individual?: Reference;
};

export type FhirEncounter = FhirResourceBase & {
  resourceType: 'Encounter';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  class?: Coding;
  subject?: Reference;
  participant?: EncounterParticipant[];
  period?: Period;
  reasonCode?: CodeableConcept[];
  serviceProvider?: Reference;
  extension?: Extension[];
};
