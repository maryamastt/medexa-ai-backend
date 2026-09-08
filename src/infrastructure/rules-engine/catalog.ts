import { randomUUID } from 'crypto';
import {
  RESOLUTION_CATEGORIES,
  RULE_STATUS,
  type BrvrRow,
  type DivergenceResolutionRow,
  type DivergenceRow,
  type ExecutableRule,
  type RegulatoryRow,
  type ResolutionCategoryRow,
  type RuleVersionSnap,
} from './types';

export const RULES_CATALOG = 'RULES_CATALOG';

export interface RulesCatalog {
  snapshot(tenantId?: string | null): {
    executable: ExecutableRule[];
    versions: RuleVersionSnap[];
    regulatory: RegulatoryRow[];
    brvr: BrvrRow[];
  };
  listRules(filter?: { tenantId?: string | null; workflowStep?: string; status?: string }): ExecutableRule[];
  getRule(id: string): ExecutableRule | undefined;
  findRuleByCode(tenantId: string | null | undefined, code: string): ExecutableRule | undefined;
  listVersions(ruleId: string): RuleVersionSnap[];
  listCategories(): ResolutionCategoryRow[];
  getCategory(key: string): ResolutionCategoryRow | undefined;
  getResolution(id: string): DivergenceResolutionRow | undefined;
  getDivergence(id: string): DivergenceRow | undefined;
  saveRule(rule: ExecutableRule): ExecutableRule;
  saveVersion(version: RuleVersionSnap): RuleVersionSnap;
  saveResolution(row: DivergenceResolutionRow): DivergenceResolutionRow;
  saveDivergence(row: DivergenceRow): DivergenceRow;
  saveRegulatory(row: RegulatoryRow): RegulatoryRow;
  saveBrvr(row: BrvrRow): { row: BrvrRow; skippedOfficial: boolean };
  listBrvr(): BrvrRow[];
  listRegulatory(categories?: string[]): RegulatoryRow[];
}

export class InMemoryRulesStore implements RulesCatalog {
  rules: ExecutableRule[] = [];
  versions: RuleVersionSnap[] = [];
  regulatory: RegulatoryRow[] = [];
  brvr: BrvrRow[] = [];
  categories: ResolutionCategoryRow[] = RESOLUTION_CATEGORIES.map((c) => ({ ...c }));
  divergences: DivergenceRow[] = [];
  resolutions: DivergenceResolutionRow[] = [];
  private readonly hydratedVersionRuleIds = new Map<string, Set<string>>();

  reset(): void {
    this.rules = [];
    this.versions = [];
    this.regulatory = [];
    this.brvr = [];
    this.categories = RESOLUTION_CATEGORIES.map((c) => ({ ...c }));
    this.divergences = [];
    this.resolutions = [];
    this.hydratedVersionRuleIds.clear();
  }

  snapshot(tenantId?: string | null) {
    const executable = tenantId === undefined
      ? this.rules
      : this.rules.filter((rule) => rule.tenantId == null || rule.tenantId === tenantId);
    const ruleIds = new Set(executable.map((rule) => rule.id));
    return {
      executable: [...executable],
      versions: this.versions.filter((version) => ruleIds.has(version.ruleId)),
      regulatory: [...this.regulatory],
      brvr: [...this.brvr],
    };
  }

  replaceTenantRules(
    tenantId: string,
    kind: ExecutableRule['kind'],
    rules: ExecutableRule[],
  ): void {
    this.rules = this.rules
      .filter((rule) => rule.tenantId !== tenantId || rule.kind !== kind)
      .concat(rules);
  }

  replaceTenantVersions(tenantId: string, versions: RuleVersionSnap[]): void {
    const previousRuleIds = this.hydratedVersionRuleIds.get(tenantId) ?? new Set<string>();
    const nextRuleIds = new Set(versions.map((version) => version.ruleId));
    const replacedRuleIds = new Set([...previousRuleIds, ...nextRuleIds]);
    this.versions = this.versions
      .filter((version) => !replacedRuleIds.has(version.ruleId))
      .concat(versions);
    this.hydratedVersionRuleIds.set(tenantId, nextRuleIds);
  }

  replaceTenantDivergences(tenantId: string, rows: DivergenceRow[]): void {
    this.divergences = this.divergences
      .filter((row) => row.tenantId !== tenantId)
      .concat(rows);
  }

  replaceTenantResolutions(tenantId: string, rows: DivergenceResolutionRow[]): void {
    this.resolutions = this.resolutions
      .filter((row) => row.tenantId !== tenantId)
      .concat(rows);
  }

  listRules(filter: { tenantId?: string | null; workflowStep?: string; status?: string } = {}): ExecutableRule[] {
    return this.rules.filter((rule) => {
      if (rule.kind !== 'rule' || rule.deletedAt) return false;
      if (filter.workflowStep && rule.workflowStep !== filter.workflowStep) return false;
      if (filter.status && rule.status !== filter.status) return false;
      if (filter.tenantId !== undefined) {
        if (rule.tenantId != null && rule.tenantId !== filter.tenantId) return false;
      }
      return true;
    });
  }

  getRule(id: string): ExecutableRule | undefined {
    return this.rules.find((r) => r.id === id);
  }

  findRuleByCode(tenantId: string | null | undefined, code: string): ExecutableRule | undefined {
    return this.rules.find(
      (r) => r.kind === 'rule' && r.code === code && r.deletedAt == null && (r.tenantId ?? null) === (tenantId ?? null),
    );
  }

  listVersions(ruleId: string): RuleVersionSnap[] {
    return this.versions.filter((v) => v.ruleId === ruleId).sort((a, b) => b.version - a.version);
  }

  listCategories(): ResolutionCategoryRow[] {
    return [...this.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  getCategory(key: string): ResolutionCategoryRow | undefined {
    return this.categories.find((c) => c.key === key);
  }

  getResolution(id: string): DivergenceResolutionRow | undefined {
    return this.resolutions.find((r) => r.id === id);
  }

  getDivergence(id: string): DivergenceRow | undefined {
    return this.divergences.find((d) => d.id === id);
  }

  saveRule(rule: ExecutableRule): ExecutableRule {
    const i = this.rules.findIndex((r) => r.id === rule.id);
    if (i >= 0) this.rules[i] = rule;
    else this.rules.push(rule);
    return rule;
  }

  saveVersion(version: RuleVersionSnap): RuleVersionSnap {
    this.versions.push(version);
    return version;
  }

  saveResolution(row: DivergenceResolutionRow): DivergenceResolutionRow {
    const i = this.resolutions.findIndex((r) => r.id === row.id);
    if (i >= 0) this.resolutions[i] = row;
    else this.resolutions.push(row);
    return row;
  }

  saveDivergence(row: DivergenceRow): DivergenceRow {
    const i = this.divergences.findIndex((d) => d.id === row.id);
    if (i >= 0) this.divergences[i] = row;
    else this.divergences.push(row);
    return row;
  }

  saveRegulatory(row: RegulatoryRow): RegulatoryRow {
    const i = this.regulatory.findIndex((r) => r.key === row.key);
    if (i >= 0) this.regulatory[i] = row;
    else this.regulatory.push(row);
    return row;
  }

  saveBrvr(row: BrvrRow): { row: BrvrRow; skippedOfficial: boolean } {
    const existing = this.brvr.find((b) => b.eclVrId === row.eclVrId);
    if (existing && !existing.local && !row.local) {
      return { row: existing, skippedOfficial: true };
    }
    if (existing) {
      const merged = { ...existing, ...row, id: existing.id };
      const i = this.brvr.findIndex((b) => b.id === existing.id);
      this.brvr[i] = merged;
      return { row: merged, skippedOfficial: false };
    }
    const created = { ...row, id: row.id || randomUUID() };
    this.brvr.push(created);
    return { row: created, skippedOfficial: false };
  }

  listBrvr(): BrvrRow[] {
    return [...this.brvr];
  }

  listRegulatory(categories?: string[]): RegulatoryRow[] {
    if (!categories?.length) return [...this.regulatory];
    return this.regulatory.filter((r) => categories.includes(r.category));
  }
}

export function newRuleId(): string {
  return randomUUID();
}
