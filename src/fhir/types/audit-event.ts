import type {
  Coding,
  Extension,
  FhirResourceBase,
  Identifier,
  Meta,
  Reference,
} from './base';

export const AUDIT_EVENT_PROFILE_URL =
  'https://fhir.medexa.ai/StructureDefinition/medexa-audit-event';
export const AUDIT_EVENT_PROFILE_VERSION = '1.0.0';

export type FhirAuditEvent = FhirResourceBase & {
  resourceType: 'AuditEvent';
  meta?: Meta;
  identifier?: Identifier[];
  type?: Coding;
  recorded?: string;
  outcomeDesc?: string;
  agent?: Array<{ who?: Reference; requestor?: boolean }>;
  source?: { observer?: Reference };
  entity?: Array<{ what?: Reference }>;
  extension?: Extension[];
};
