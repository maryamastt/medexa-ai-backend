import {
  citationSourceForRuleSource,
  toApiRuleStatus,
} from '../constants/rule-enums';

export function serializeRule(rule: {
  id: string;
  code: string;
  source: string;
  payer?: string | null;
  workflowStep: string;
  scope: string;
  condition: string;
  handling: string;
  provenance: string;
  status: string;
  addedFrom?: string | null;
  procedureCodes?: string[];
  encounterClass?: string | null;
  facilityId?: string | null;
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  versions?: Array<{
    id: string;
    version: number;
    rulesetVersion: string;
    effectiveDate: Date;
    effectiveTo?: Date | null;
    condition: string;
    outcome: string;
    reasonCode: string;
    text?: string | null;
    publishedBy: string;
    publishedAt: Date;
  }>;
}) {
  const activeVersion = rule.versions?.[0] ?? null;
  return {
    id: rule.id,
    code: rule.code,
    source: rule.source,
    citationSource: citationSourceForRuleSource(rule.source),
    status: rule.status,
    apiStatus: toApiRuleStatus(rule.status, rule.effectiveFrom),
    selector: {
      payerId: rule.payer ?? null,
      procedureCodes: rule.procedureCodes ?? [],
      workflowStep: rule.workflowStep,
      encounterClass: rule.encounterClass ?? null,
      facilityId: rule.facilityId ?? null,
    },
    scope: rule.scope,
    condition: rule.condition,
    handling: rule.handling,
    provenance: rule.provenance,
    addedFrom: rule.addedFrom ?? null,
    effectiveFrom: rule.effectiveFrom,
    effectiveTo: rule.effectiveTo,
    activeVersion: activeVersion
      ? {
          id: activeVersion.id,
          version: activeVersion.version,
          rulesetVersion: activeVersion.rulesetVersion,
          effectiveFrom: activeVersion.effectiveDate,
          effectiveTo: activeVersion.effectiveTo,
          condition: activeVersion.condition,
          outcome: activeVersion.outcome,
          reasonCode: activeVersion.reasonCode,
          text: activeVersion.text,
          publishedBy: activeVersion.publishedBy,
          publishedAt: activeVersion.publishedAt,
        }
      : null,
    audit: {
      createdAt: rule.createdAt,
      updatedAt: rule.updatedAt,
    },
  };
}

export function serializeBrvr(row: {
  id: string;
  eclVrId: string;
  object: string;
  element: string;
  rule: string;
  transactions: unknown;
  local: boolean;
}) {
  return {
    id: row.id,
    eclVrId: row.eclVrId,
    object: row.object,
    element: row.element,
    rule: row.rule,
    transactions: row.transactions,
    local: row.local,
    source: 'BRVR' as const,
  };
}
