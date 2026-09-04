import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  PROVENANCE_PROFILE_URL,
  PROVENANCE_PROFILE_VERSION,
  type FhirProvenance,
} from '../types/provenance';

/** LLD provenance row shape (WP-40) — may be backed by `provenance` table. */
export type ProvenanceRow = {
  id: string;
  tenantId: string;
  resourceType: string;
  resourceId: string;
  source: string;
  agent?: string | null;
  modelInvocationId?: string | null;
  ruleIds: string[] | unknown;
  createdAt: Date;
};

function ruleIdList(ruleIds: string[] | unknown): string[] {
  if (Array.isArray(ruleIds)) {
    return ruleIds.filter((id): id is string => typeof id === 'string');
  }
  return [];
}

/** WP-40 — provenance → FHIR Provenance (read-only). */
export function provenanceToFhir(row: ProvenanceRow): Record<string, unknown> {
  const agents = [
    { type: { text: 'source' }, who: { display: row.source } },
  ];
  if (row.agent) {
    agents.push({ type: { text: 'agent' }, who: { display: row.agent } });
  }

  const extensions = [
    tenantExtension(row.tenantId),
    ...ruleIdList(row.ruleIds).map((ruleId) => ({
      url: codesys.PROVENANCE_RULE_CITED_EXTENSION,
      valueString: ruleId,
    })),
  ];
  if (row.modelInvocationId) {
    extensions.push({
      url: codesys.PROVENANCE_MODEL_INVOCATION_EXTENSION,
      valueIdentifier: {
        system: idsys.MODEL_INVOCATION_ID,
        value: row.modelInvocationId,
      },
    });
  }

  const resource: FhirProvenance = {
    resourceType: 'Provenance',
    id: row.id,
    meta: {
      versionId: PROVENANCE_PROFILE_VERSION,
      profile: [PROVENANCE_PROFILE_URL],
    },
    identifier: [
      { system: idsys.PROVENANCE_ID, value: row.id, use: 'usual' },
    ],
    target: [
      {
        reference: `${row.resourceType}/${row.resourceId}`,
        type: row.resourceType,
      },
    ],
    recorded: row.createdAt.toISOString(),
    agent: agents,
    extension: extensions,
  };
  return dump(resource as unknown as Record<string, unknown>);
}
