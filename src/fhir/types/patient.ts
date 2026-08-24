import type {
  Address,
  ContactPoint,
  Extension,
  FhirResourceBase,
  HumanName,
  Identifier,
  Meta,
} from './base';

export const PATIENT_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-patient';
export const PATIENT_PROFILE_VERSION = '1.0.0';

export type FhirPatient = FhirResourceBase & {
  resourceType: 'Patient';
  meta?: Meta;
  identifier?: Identifier[];
  active?: boolean;
  name?: HumanName[];
  telecom?: ContactPoint[];
  gender?: string;
  birthDate?: string;
  address?: Address[];
  extension?: Extension[];
};
