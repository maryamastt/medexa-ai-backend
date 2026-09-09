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

/**
 * Deliberately narrow one-off bootstrap. It never creates supporting demo data
 * and it can only operate inside the fixed demo tenant's RLS transaction.
 */
@Injectable()
export class DemoRulesBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async run(options: DemoRulesBootstrapOptions): Promise<DemoRulesBootstrapReport> {
    const items = await this.prisma.runWithTenant(
      { tenantId: DEMO_RUN_TENANT_ID, role: 'service' },
      async () => {
        const db = this.prisma.db;
        const results: DemoRulesBootstrapItem[] = [];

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

          const rule = await db.rule.upsert({
            where: {
              uniq_rule_tenant_code: {
                tenantId: DEMO_RUN_TENANT_ID,
                code: definition.code,
              },
            },
            create: {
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
            update: {},
          });

          const version = await db.ruleVersion.upsert({
            where: {
              uniq_rule_version: {
                ruleId: rule.id,
                version: definition.version.version,
              },
            },
            create: {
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
            update: {},
          });

          results.push({
            code: definition.code,
            ruleId: rule.id,
            versionId: version.id,
            rule: existingRule ? 'existing' : 'created',
            version: existingVersion ? 'existing' : 'created',
          });
        }

        return results;
      },
    );

    return {
      mode: options.apply ? 'apply' : 'dry-run',
      tenantId: DEMO_RUN_TENANT_ID,
      rulesCreated: items.filter((item) => item.rule === 'created').length,
      versionsCreated: items.filter((item) => item.version === 'created').length,
      items,
    };
  }
}

