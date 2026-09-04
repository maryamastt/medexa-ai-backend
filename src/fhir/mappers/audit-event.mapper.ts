import type { AuditEvent, Case } from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  AUDIT_EVENT_PROFILE_URL,
  AUDIT_EVENT_PROFILE_VERSION,
  type FhirAuditEvent,
} from '../types/audit-event';

export type AuditEventRow = Pick<
  AuditEvent,
  | 'id'
  | 'tenantId'
  | 'caseId'
  | 'action'
  | 'actor'
  | 'detail'
  | 'createdAt'
  | 'sequence'
  | 'contentHash'
  | 'prevHash'
> & {
  case?: Pick<Case, 'caseRef'> | null;
  occurredAt?: Date | null;
  sequence?: number | bigint | null;
  contentHash?: string | null;
  prevHash?: string | null;
};

/** WP-39 — audit_event → FHIR AuditEvent (read-only). */
export function auditEventToFhir(event: AuditEventRow): Record<string, unknown> {
  const entities = [];
  if (event.case?.caseRef) {
    entities.push({
      what: {
        identifier: { system: idsys.CASE_REF, value: event.case.caseRef },
      },
    });
  }

  const extensions = [tenantExtension(event.tenantId)];
  if (event.sequence != null) {
    extensions.push({
      url: codesys.AUDIT_EVENT_SEQUENCE_EXTENSION,
      valueDecimal: Number(event.sequence),
    });
  }
  if (event.contentHash) {
    extensions.push({
      url: codesys.AUDIT_EVENT_HASH_EXTENSION,
      valueString: event.contentHash,
    });
  }
  if (event.prevHash) {
    extensions.push({
      url: codesys.AUDIT_EVENT_PREV_HASH_EXTENSION,
      valueString: event.prevHash,
    });
  }

  const resource: FhirAuditEvent = {
    resourceType: 'AuditEvent',
    id: event.id,
    meta: {
      versionId: AUDIT_EVENT_PROFILE_VERSION,
      profile: [AUDIT_EVENT_PROFILE_URL],
    },
    identifier: [
      { system: idsys.AUDIT_EVENT_ID, value: event.id, use: 'usual' },
    ],
    type: {
      system: codesys.AUDIT_ACTION_TYPE,
      code: event.action,
      display: event.action,
    },
    recorded: (event.createdAt ?? event.occurredAt ?? new Date()).toISOString(),
    outcomeDesc: event.detail,
    agent: [{ who: { display: event.actor }, requestor: true }],
    source: {
      observer: {
        identifier: { system: idsys.TENANT_ID, value: event.tenantId },
      },
    },
    entity: entities,
    extension: extensions,
  };
  return dump(resource as unknown as Record<string, unknown>);
}
