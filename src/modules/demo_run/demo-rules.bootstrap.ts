import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { DEMO_RUN_TENANT_ID } from './demo-run.constants';
import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from './demo-rule-definitions';

export interface DemoRulesBootstrapOptions {
  apply: boolean;
}

export interface DemoRulesBootstrapItem {
  code: string;
  ruleId: string;
  versionId: string;
  rule: 'missing' | 'existing' | 'created';
  version: 'missing' | 'existing' | 'created';
}

export interface DemoRulesBootstrapReport {
  mode: 'dry-run' | 'apply';
  tenantId: string;
  rulesCreated: number;
  versionsCreated: number;
  items: DemoRulesBootstrapItem[];
}

function sameDate(actual: Date | string | null | undefined, expected: string): boolean {
  if (actual instanceof Date) return actual.toISOString().slice(0, 10) === expected;
  return typeof actual === 'string' && actual.slice(0, 10) === expected;
}

function jsonEqual(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/**
 * Deliberately narrow one-off bootstrap. It never creates supporting demo data
 * and it can only operate inside the fixed demo tenant's RLS transaction.
 */
@Injectable()
export class DemoRulesBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async run(options: DemoRulesBootstrapOptions): Promise<DemoRulesBootstrapReport> {
    return this.prisma.runWithTenant(
      { tenantId: DEMO_RUN_TENANT_ID, role: 'service' },
      () => this.runInCurrentTransaction(options),
    );
  }

  /** Used by the production remediation's encompassing serializable transaction. */
  async runInCurrentTransaction(
    options: DemoRulesBootstrapOptions,
  ): Promise<DemoRulesBootstrapReport> {
        const db = this.prisma.db;
        const inspected: Array<{
          definition: (typeof DEMO_EXECUTABLE_RULE_DEFINITIONS)[number];
          existingRule: Awaited<ReturnType<typeof db.rule.findUnique>>;
          existingVersion: Awaited<ReturnType<typeof db.ruleVersion.findFirst>>;
        }> = [];

        for (const definition of DEMO_EXECUTABLE_RULE_DEFINITIONS) {
          const existingRule = await db.rule.findUnique({
            where: {
              uniq_rule_tenant_code: {
                tenantId: DEMO_RUN_TENANT_ID,
                code: definition.code,
              },
            },
          });
          const ruleId = existingRule?.id ?? definition.id;
          const existingVersion = await db.ruleVersion.findFirst({
            where: {
              ruleId,
              version: definition.version.version,
              rule: { tenantId: DEMO_RUN_TENANT_ID },
            },
          });

          if (existingRule) {
            const conflicts = [
              existingRule.id !== definition.id && 'id',
              existingRule.source !== definition.source && 'source',
              existingRule.payer !== definition.payer && 'payer',
              existingRule.workflowStep !== definition.workflowStep && 'workflowStep',
              existingRule.scope !== definition.scope && 'scope',
              existingRule.condition !== definition.condition && 'condition',
              existingRule.handling !== definition.handling && 'handling',
              existingRule.provenance !== definition.provenance && 'provenance',
              existingRule.status !== definition.status && 'status',
              !jsonEqual(existingRule.procedureCodes, [...definition.procedureCodes]) && 'procedureCodes',
              !sameDate(existingRule.effectiveFrom, definition.effectiveFrom) && 'effectiveFrom',
              existingRule.deletedAt !== null && 'deletedAt',
            ].filter((field): field is string => typeof field === 'string');
            if (conflicts.length > 0) {
              throw new Error(`Demo rule identity conflict: ${definition.code} (${conflicts.join(',')})`);
            }
          }
          if (existingVersion && (
            existingVersion.id !== definition.version.id ||
            existingVersion.rulesetVersion !== definition.version.rulesetVersion ||
            !sameDate(existingVersion.effectiveDate, definition.version.effectiveDate) ||
            existingVersion.condition !== definition.version.condition ||
            existingVersion.outcome !== definition.version.outcome ||
            existingVersion.reasonCode !== definition.version.reasonCode ||
            existingVersion.text !== definition.version.text
          )) {
            throw new Error(`Demo rule version identity conflict: ${definition.code}`);
          }

          inspected.push({ definition, existingRule, existingVersion });
        }

        const results: DemoRulesBootstrapItem[] = [];
        for (const { definition, existingRule, existingVersion } of inspected) {
          const ruleId = existingRule?.id ?? definition.id;

          if (!options.apply) {
            results.push({
              code: definition.code,
              ruleId,
              versionId: existingVersion?.id ?? definition.version.id,
              rule: existingRule ? 'existing' : 'missing',
              version: existingVersion ? 'existing' : 'missing',
            });
            continue;
          }

          const rule = existingRule ?? await db.rule.create({
            data: {
              id: definition.id,
              tenantId: DEMO_RUN_TENANT_ID,
              code: definition.code,
              source: definition.source,
              payer: definition.payer,
              workflowStep: definition.workflowStep,
              scope: definition.scope,
              condition: definition.condition,
              handling: definition.handling,
              provenance: definition.provenance,
              status: definition.status,
              procedureCodes: [...definition.procedureCodes],
              effectiveFrom: new Date(`${definition.effectiveFrom}T00:00:00.000Z`),
            },
          });

          const version = existingVersion ?? await db.ruleVersion.create({
            data: {
              id: definition.version.id,
              ruleId: rule.id,
              version: definition.version.version,
              rulesetVersion: definition.version.rulesetVersion,
              effectiveDate: new Date(`${definition.version.effectiveDate}T00:00:00.000Z`),
              condition: definition.version.condition,
              outcome: definition.version.outcome,
              reasonCode: definition.version.reasonCode,
              text: definition.version.text,
            },
          });

          results.push({
            code: definition.code,
            ruleId: rule.id,
            versionId: version.id,
            rule: existingRule ? 'existing' : 'created',
            version: existingVersion ? 'existing' : 'created',
          });
        }

        return this.report(options, results);
  }

  private report(
    options: DemoRulesBootstrapOptions,
    items: DemoRulesBootstrapItem[],
  ): DemoRulesBootstrapReport {
    return {
      mode: options.apply ? 'apply' : 'dry-run',
      tenantId: DEMO_RUN_TENANT_ID,
      rulesCreated: items.filter((item) => item.rule === 'created').length,
      versionsCreated: items.filter((item) => item.version === 'created').length,
      items,
    };
  }
}
