import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AgentMode } from '../enums';
import {
  canMintLearnedRule,
  isDivergenceCategory,
} from '../divergence-categories';
import { ReconciliationRepository } from '../reconciliation.repository';
import { isUuid } from '../../../common/tenancy/tenant-context';

const AGENT_ID = 'reconciliation';

/** WP-113 gates — Assist ≥88%, Autonomous ≥96%; sample floors from API §5.11 / mock panel. */
const ASSIST_ACCURACY = 88;
const AUTONOMOUS_ACCURACY = 96;

function minSampleAssist(): number {
  const n = Number(process.env.RECON_GRAD_MIN_SAMPLE_ASSIST ?? 200);
  return Number.isFinite(n) && n > 0 ? n : 200;
}

function minSampleAutonomous(): number {
  const n = Number(process.env.RECON_GRAD_MIN_SAMPLE_AUTONOMOUS ?? 1000);
  return Number.isFinite(n) && n > 0 ? n : 1000;
}

export interface GraduationCellView {
  id: string;
  tenantId: string;
  agentId: string;
  payer: string;
  mode: AgentMode;
  accuracy: number;
  cases: number;
  gapToNext: number | null;
  nextMode: AgentMode | null;
}

export interface DivergenceView {
  id: string;
  tenantId: string;
  caseId: string;
  claimId?: string;
  agent: string;
  payer: string;
  status: string;
  agentDecision: string;
  humanDecision: string;
  reasonCategory?: string | null;
  notes?: string | null;
  detectedAt: string;
  shadowComparisonId?: string;
  resolution?: {
    category: string;
    notes: string;
    resolvedAt: string;
    resolvedBy: string;
  } | null;
}

@Injectable()
export class GraduationService {
  private readonly logger = new Logger(GraduationService.name);

  constructor(private readonly repo: ReconciliationRepository) {}

  /**
   * Env `RECON_DEFAULT_AGENT_MODE` overrides cell lookup when set.
   * Otherwise GraduationCell mode for agent=reconciliation × payerId (default SHADOW).
   */
  async resolveAgentMode(tenantId: string, payerId: string): Promise<AgentMode> {
    const raw = (process.env.RECON_DEFAULT_AGENT_MODE ?? '').trim().toUpperCase();
    if (raw === AgentMode.AUTONOMOUS) return AgentMode.AUTONOMOUS;
    if (raw === AgentMode.ASSIST) return AgentMode.ASSIST;
    if (raw === AgentMode.SHADOW) return AgentMode.SHADOW;
    const fromCell = await this.repo.getGraduationCellMode(tenantId, AGENT_ID, payerId);
    if (fromCell === AgentMode.AUTONOMOUS) return AgentMode.AUTONOMOUS;
    if (fromCell === AgentMode.ASSIST) return AgentMode.ASSIST;
    return AgentMode.SHADOW;
  }

  async listCells(tenantId: string): Promise<GraduationCellView[]> {
    const rows = await this.repo.listGraduationCells(tenantId, AGENT_ID);
    return rows.map((r) => this.toCellView(r));
  }

  async listDivergences(
    tenantId: string,
    status?: string,
  ): Promise<DivergenceView[]> {
    return this.repo.listDivergences(tenantId, { agent: AGENT_ID, status });
  }

  async getDivergence(tenantId: string, id: string): Promise<DivergenceView> {
    const row = await this.repo.getDivergence(tenantId, id);
    if (!row) throw new NotFoundException(`Divergence ${id} not found`);
    return row;
  }

  async resolveDivergence(
    tenantId: string,
    id: string,
    input: { category: string; notes: string; resolvedBy: string },
  ): Promise<DivergenceView> {
    const category = String(input.category ?? '').trim();
    const notes = String(input.notes ?? '').trim();
    if (!isDivergenceCategory(category)) {
      throw new BadRequestException(
        `Invalid divergence category "${category}". Use one of eight WP-111 categories.`,
      );
    }
    if (!notes) {
      throw new BadRequestException('resolve requires free-text notes with category.');
    }

    const resolved = await this.repo.resolveDivergence(tenantId, id, {
      category,
      notes,
      resolvedBy: input.resolvedBy,
    });
    if (!resolved) throw new NotFoundException(`Divergence ${id} not found`);

    if (canMintLearnedRule(category)) {
      await this.repo.createLearningEvent(tenantId, {
        kind: 'rule',
        title: `Learning candidate: ${category}`,
        detail: `divergence=${id}; ${notes}`,
        impact: 'candidate_rule',
        href: `/divergence-queue/${id}`,
      });
    } else {
      await this.repo.createLearningEvent(tenantId, {
        kind: 'divergence',
        title: `Divergence resolved: ${category}`,
        detail: notes,
        impact: 'resolved',
        href: `/divergence-queue/${id}`,
      });
    }

    return resolved;
  }

  async listLearningEvents(tenantId: string, limit = 50) {
    return this.repo.listLearningEvents(tenantId, limit);
  }

  /**
   * After SHADOW/ASSIST decide — persist ShadowComparison when caseId is UUID.
   * humanDecision starts PENDING until Accept/Reject.
   */
  async writeShadowAfterDecide(params: {
    tenantId: string;
    caseId: string;
    agentDecision: string;
    mode: AgentMode;
  }): Promise<void> {
    if (params.mode !== AgentMode.SHADOW && params.mode !== AgentMode.ASSIST) return;
    if (!isUuid(params.caseId)) return;
    await this.repo.writeShadowComparison(params.tenantId, {
      caseId: params.caseId,
      agentDecision: params.agentDecision || 'OPEN',
      humanDecision: 'PENDING',
      isDivergence: false,
      resolved: false,
    });
  }

  /**
   * Accept → agreement accuracy up + promote gate.
   * Reject → accuracy down + demote gate + optional LearningEvent already via divergence.
   */
  async recordReviewOutcome(params: {
    tenantId: string;
    payerId: string;
    agreed: boolean;
  }): Promise<GraduationCellView> {
    const cell = await this.repo.getOrCreateGraduationCell(
      params.tenantId,
      AGENT_ID,
      params.payerId,
    );
    const cases = cell.cases + 1;
    const agreements = Math.round((cell.accuracy / 100) * cell.cases) + (params.agreed ? 1 : 0);
    const accuracy = Math.round((agreements / cases) * 10000) / 100;
    const nextMode = this.applyGates(cell.mode as AgentMode, accuracy, cases);
    const promoted = this.rank(nextMode) > this.rank(cell.mode as AgentMode);
    const demoted = this.rank(nextMode) < this.rank(cell.mode as AgentMode);

    const updated = await this.repo.upsertGraduationCell(params.tenantId, {
      agentId: AGENT_ID,
      payer: params.payerId,
      mode: nextMode,
      accuracy,
      cases,
    });

    if (promoted) {
      await this.repo.createLearningEvent(params.tenantId, {
        kind: 'graduation',
        title: `Reconciliation graduated → ${nextMode}`,
        detail: `payer=${params.payerId}; accuracy=${accuracy}%; cases=${cases}`,
        impact: `${cell.mode} → ${nextMode}`,
        href: '/trust',
      });
      this.logger.log(
        `Graduation promote ${params.payerId}: ${cell.mode} → ${nextMode} (${accuracy}% / ${cases})`,
      );
    } else if (demoted) {
      await this.repo.createLearningEvent(params.tenantId, {
        kind: 'graduation',
        title: `Reconciliation demoted → ${nextMode}`,
        detail: `payer=${params.payerId}; accuracy=${accuracy}%; cases=${cases}`,
        impact: `${cell.mode} → ${nextMode}`,
        href: '/trust',
      });
      this.logger.warn(
        `Graduation demote ${params.payerId}: ${cell.mode} → ${nextMode} (${accuracy}% / ${cases})`,
      );
    } else if (params.agreed) {
      await this.repo.createLearningEvent(params.tenantId, {
        kind: 'accuracy',
        title: 'Reconciliation agreement recorded',
        detail: `payer=${params.payerId}; accuracy=${accuracy}%; cases=${cases}`,
        impact: 'accuracy+',
      });
    }

    return this.toCellView(updated);
  }

  applyGates(mode: AgentMode, accuracy: number, cases: number): AgentMode {
    // Demotion on regression first
    if (mode === AgentMode.AUTONOMOUS && accuracy < AUTONOMOUS_ACCURACY) {
      return accuracy >= ASSIST_ACCURACY && cases >= minSampleAssist()
        ? AgentMode.ASSIST
        : AgentMode.SHADOW;
    }
    if (mode === AgentMode.ASSIST && accuracy < ASSIST_ACCURACY) {
      return AgentMode.SHADOW;
    }
    // Promotion
    if (
      (mode === AgentMode.SHADOW || mode === AgentMode.ASSIST) &&
      accuracy >= AUTONOMOUS_ACCURACY &&
      cases >= minSampleAutonomous()
    ) {
      return AgentMode.AUTONOMOUS;
    }
    if (
      mode === AgentMode.SHADOW &&
      accuracy >= ASSIST_ACCURACY &&
      cases >= minSampleAssist()
    ) {
      return AgentMode.ASSIST;
    }
    return mode;
  }

  private rank(mode: AgentMode): number {
    if (mode === AgentMode.AUTONOMOUS) return 2;
    if (mode === AgentMode.ASSIST) return 1;
    return 0;
  }

  private toCellView(r: {
    id: string;
    tenantId: string;
    agentId: string;
    payer: string;
    mode: string;
    accuracy: number;
    cases: number;
  }): GraduationCellView {
    const mode =
      r.mode === AgentMode.AUTONOMOUS
        ? AgentMode.AUTONOMOUS
        : r.mode === AgentMode.ASSIST
          ? AgentMode.ASSIST
          : AgentMode.SHADOW;
    let nextMode: AgentMode | null = null;
    let gapToNext: number | null = null;
    if (mode === AgentMode.SHADOW) {
      nextMode = AgentMode.ASSIST;
      gapToNext = Math.max(0, ASSIST_ACCURACY - r.accuracy);
    } else if (mode === AgentMode.ASSIST) {
      nextMode = AgentMode.AUTONOMOUS;
      gapToNext = Math.max(0, AUTONOMOUS_ACCURACY - r.accuracy);
    }
    return {
      id: r.id,
      tenantId: r.tenantId,
      agentId: r.agentId,
      payer: r.payer,
      mode,
      accuracy: r.accuracy,
      cases: r.cases,
      gapToNext,
      nextMode,
    };
  }
}
