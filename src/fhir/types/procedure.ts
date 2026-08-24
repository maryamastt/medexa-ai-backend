import type {
  CodeableConcept,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Reference,
} from './base';

export const PROCEDURE_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-procedure';
export const PROCEDURE_PROFILE_VERSION = '1.0.0';

export type ProcedurePerformer = {
  actor?: Reference;
};

export type FhirProcedure = FhirResourceBase & {
  resourceType: 'Procedure';
  meta?: Meta;
  identifier?: Identifier[];
  status?: string;
  code?: CodeableConcept;
  subject?: Reference;
  encounter?: Reference | null;
  performer?: ProcedurePerformer[];
  extension?: Extension[];
};
