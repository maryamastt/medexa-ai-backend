import { Injectable, Optional } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { Scope, ROLE_SCOPES } from '../../common/auth/scopes';
import { RULES_CATALOG, type RulesCatalog } from '../../infrastructure/rules-engine/catalog';
import { RulesPrismaSync } from '../../infrastructure/rules-engine/prisma-sync';
import { BedrockGateway } from '../../infrastructure/bedrock/bedrock.gateway';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  DEMO_RUN_TENANT_ID,
  isDemoRunEnabled,
} from '../demo_run/demo-run.constants';
import { DEMO_PATIENT_PROFILES } from '../demo_run/profiles/demo-patient-profiles';
import { isLivePipelineEnabled } from './live-pipeline.constants';
import type { ReadinessCheck } from './live-pipeline.types';

const LAB_SCOPES = ROLE_SCOPES.coordinator ?? [
  Scope.PREAUTH_READ,
  Scope.PREAUTH_WRITE,
  Scope.PREAUTH_SUBMIT,
  Scope.AGENT_RUN,
  Scope.ELIGIBILITY_RUN,
  Scope.CLAIM_WRITE,
  Scope.CLAIM_SUBMIT,
  Scope.RECONCILIATION_WRITE,
  Scope.DENIAL_WRITE,
];

@Injectable()
export class LivePipelineReadinessService {
  constructor(
    @Inject(RULES_CATALOG) private readonly catalog: RulesCatalog,
    @Optional() private readonly rulesSync?: RulesPrismaSync,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly bedrock?: BedrockGateway,
  ) {}

  async check(principalScopes?: string[]): Promise<{
    enabled: boolean;
    checks: ReadinessCheck[];
    blockers: string[];
  }> {
    const checks: ReadinessCheck[] = [];

    checks.push({
      key: 'live_pipeline_enabled',
      ok: isLivePipelineEnabled(),
      blocker: true,
      detail: isLivePipelineEnabled()
        ? 'LIVE_PIPELINE_ENABLED=true'
        : 'Set LIVE_PIPELINE_ENABLED=true (non-production)',
    });

    checks.push({
      key: 'demo_run_enabled',
      ok: isDemoRunEnabled(),
      blocker: true,
      detail: isDemoRunEnabled()
        ? 'recon agent mode = AUTONOMOUS'
        : 'Set DEMO_RUN_ENABLED=true for autonomous recon side effects',
    });

    await this.rulesSync?.ensureTenantHydrated(DEMO_RUN_TENANT_ID);
    const snap = this.catalog.snapshot(DEMO_RUN_TENANT_ID);
    const ruleCount = snap.executable.length;
    const versionCount = snap.versions.length;
    const brvrCount = snap.brvr.length;
    checks.push({
      key: 'rules_catalog',
      ok: ruleCount > 0,
      blocker: true,
      detail: `executable=${ruleCount} versions=${versionCount} brvr=${brvrCount}`,
    });

    let patientCount = 0;
    if (this.prisma?.enabled) {
      patientCount = await this.prisma.patient.count({
        where: { tenantId: DEMO_RUN_TENANT_ID, deletedAt: null },
      });
    }
    checks.push({
      key: 'demo_patients',
      ok: patientCount >= DEMO_PATIENT_PROFILES.length,
      blocker: true,
      detail:
        patientCount >= DEMO_PATIENT_PROFILES.length
          ? `${DEMO_PATIENT_PROFILES.length} profiles seeded in tenant ${DEMO_RUN_TENANT_ID}`
          : `Found ${patientCount} patients — run npm run seed:demo-run`,
    });

    const scopes = principalScopes?.length ? principalScopes : [...LAB_SCOPES];
    const missing = [
      Scope.PREAUTH_WRITE,
      Scope.PREAUTH_READ,
      Scope.AGENT_RUN,
      Scope.ELIGIBILITY_RUN,
    ].filter((s) => !scopes.includes(s));
    checks.push({
      key: 'principal_scopes',
      ok: missing.length === 0,
      blocker: true,
      detail:
        missing.length === 0
          ? `scopes ok (${scopes.length} granted)`
          : `missing ${missing.join(', ')}`,
    });

    let bedrockOk = false;
    try {
      const probe = await this.bedrock?.invoke({
        tokenizedPrompt: 'ping',
        role: 'reasoning' as never,
        maxTokens: 8,
      });
      bedrockOk = Boolean(probe && !probe.stub);
    } catch {
      bedrockOk = false;
    }
    checks.push({
      key: 'bedrock',
      ok: bedrockOk,
      blocker: false,
      detail: bedrockOk
        ? 'Bedrock configured'
        : 'stub mode — appeals will use agent template fallback',
    });

    const blockers = checks.filter((c) => c.blocker && !c.ok).map((c) => c.key);
    return { enabled: isLivePipelineEnabled(), checks, blockers };
  }

  labScopes(): string[] {
    return [...LAB_SCOPES];
  }
}
