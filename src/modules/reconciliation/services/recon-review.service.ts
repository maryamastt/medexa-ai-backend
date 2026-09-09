import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ReviewAgentDecisionDto } from '../dto/review-agent-decision.dto';
import { ReviewCrossEraSuggestionDto } from '../dto/review-cross-era.dto';
import { ReconciliationEntity } from '../entities/reconciliation.types';
import { AgentMode } from '../enums';
import { isDivergenceCategory } from '../divergence-categories';
import { ASSIST_CONFIDENCE_FLOOR } from './agent-recommendation.serializer';
import { GraduationService } from './graduation.service';
import { CrossEraMatcherService } from './cross-era-matcher.service';
import { CrossEraSuggestionService } from './cross-era-suggestion.service';
import { ReconciliationRepository } from '../reconciliation.repository';
import { isUuid } from '../../../common/tenancy/tenant-context';
import { ReconStateService } from './recon-state.service';
import { ReconVarianceManagerService } from './recon-variance-manager.service';
import { ReconWorklistService } from './recon-worklist.service';
import { ReconExecutionService } from './recon-execution.service';

@Injectable()
export class ReconReviewService {
  private readonly logger = new Logger(ReconReviewService.name);
  private readonly divergences: Record<string, unknown>[] = [];

  constructor(
    private readonly state: ReconStateService,
    private readonly graduation: GraduationService,
    private readonly crossEraMatcher: CrossEraMatcherService,
    private readonly crossEraSuggestion: CrossEraSuggestionService,
    private readonly repo: ReconciliationRepository,
    private readonly varianceManager: ReconVarianceManagerService,
    private readonly worklist: ReconWorklistService,
    private readonly execution: ReconExecutionService,
  ) {}

  /**
   * Human review of agent recommendation (HLD Assist / Group L).
   * Accept → apply stored actions + accuracy bump.
   * Reject/Override → no apply + divergence (eight categories required).
   * Escalate → status only; no money/denial mutation.
   */
  async reviewAgentDecision(
    caseId: string,
    dto: ReviewAgentDecisionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
    loadReconFn?: (caseId: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ) {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.state.loadRecon(caseId, tenantId);
    const raw = String(dto.decision ?? '').toLowerCase().trim();
    const accepted =
      raw === 'accept' ||
      raw === 'accepted' ||
      raw === 'agree' ||
      raw === 'approve';
    const escalated = raw === 'escalate' || raw === 'escalated';
    const rejected =
      raw === 'reject' ||
      raw === 'rejected' ||
      raw === 'override' ||
      raw === 'disagree';
    if (!accepted && !rejected && !escalated) {
      throw new BadRequestException(
        `Invalid review decision "${dto.decision}". Use accept, reject, override, or escalate.`,
      );
    }

    if (rejected) {
      const cat = String(dto.reasonCategory ?? dto.reason_category ?? '').trim();
      if (!isDivergenceCategory(cat)) {
        throw new BadRequestException(
          'reject/override requires reasonCategory (one of eight WP-111 categories). Free-text alone is not enough.',
        );
      }
      if (!String(dto.overrideReason ?? dto.rejection_reason ?? '').trim()) {
        throw new BadRequestException(
          'reject/override requires overrideReason notes with the category.',
        );
      }
    }

    const decision = accepted ? 'accept' : escalated ? 'escalate' : 'reject';
    recon.humanDecision = decision;
    recon.overrideReason = dto.overrideReason ?? '';
    recon.humanReviewStatus = accepted
      ? 'accepted'
      : escalated
        ? 'escalated'
        : 'rejected';
    recon.reviewedById = reviewerId;
    recon.reviewedAt = new Date();
    recon.updatedAt = recon.reviewedAt;

    let denialRouted = false;
    if (accepted) {
      const mode = await this.execution.resolveAgentMode(tenantId, recon.payerId);
      const confPct =
        (recon.confidence ?? 0) <= 1
          ? (recon.confidence ?? 0) * 100
          : (recon.confidence ?? 0);
      const lowConfidenceOverride =
        dto.reasonCategory != null &&
        String(dto.reasonCategory).trim() !== '' &&
        isDivergenceCategory(String(dto.reasonCategory).trim());
      if (
        mode === AgentMode.ASSIST &&
        confPct < ASSIST_CONFIDENCE_FLOOR &&
        !lowConfidenceOverride
      ) {
        throw new BadRequestException(
          `Assist Accept blocked: confidence ${Math.round(confPct * 100) / 100}% is below ${ASSIST_CONFIDENCE_FLOOR}%. Provide reasonCategory (one of eight WP-111 categories) to override.`,
        );
      }
      const actions = recon.pendingActions ?? {
        shouldPost: false,
        varianceCase: null,
        denialHandoff: null,
      };
      let caseRef = this.state.cases.get(recon.caseId);
      if (!caseRef && this.repo.canPersist(tenantId)) {
        const found = await this.repo.findReconciliation(tenantId, caseId);
        caseRef = found?.caseRef ?? undefined;
        if (caseRef) this.state.cases.set(caseRef.id, caseRef);
      }
      if (!caseRef) {
        throw new BadRequestException(
          'Cannot Accept: claim case spine missing for side-effect apply.',
        );
      }
      const existingVariance = this.varianceManager.findOpenVarianceForRecon(recon.id);
      const denialRecord = await this.execution.applyAgentSideEffects({
        autonomous: false,
        forceApply: true,
        tenantId,
        agentOutput: { actions },
        variance: existingVariance,
        caseRef,
        reconciliation: recon,
      });
      denialRouted = Boolean(denialRecord);
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: true,
        caseId: recon.caseId,
        actualOutcome: 'accept',
      });
    } else if (rejected) {
      await this.recordDivergence(
        tenantId,
        recon,
        reviewerId,
        dto.overrideReason ?? '',
        dto.reasonCategory!,
      );
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: false,
        caseId: recon.caseId,
        actualOutcome: 'reject',
      });
    } else if (escalated) {
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: false,
        caseId: recon.caseId,
        actualOutcome: 'escalate',
      });
    }

    this.state.reconciliations.set(recon.id, recon);

    if (this.state.assertPersistAllowed(tenantId)) {
      await this.repo.updateReconciliation(tenantId, recon);
      await this.repo.saveAgentDecisionFeedback(tenantId, {
        caseId: isUuid(recon.caseId) ? recon.caseId : null,
        claimId: recon.claimId,
        payerId: recon.payerId,
        decision: recon.decision ?? 'OPEN_VARIANCE',
        explanation: recon.explanation ?? '',
        humanDecision: decision,
        overrideReason: dto.overrideReason ?? '',
        reasonCategory: dto.reasonCategory,
        humanReviewStatus: recon.humanReviewStatus ?? undefined,
        accepted,
        pendingActions: recon.pendingActions ?? undefined,
        agentDecisionId: recon.agentDecisionId,
      });
    }

    this.state.audits.push({
      tenantId,
      claimId: recon.claimId,
      actor: reviewerId,
      action: accepted
        ? 'agent_decision_accepted'
        : escalated
          ? 'agent_decision_escalated'
          : 'agent_decision_rejected',
      detail: [dto.reasonCategory, dto.overrideReason].filter(Boolean).join(': '),
      timestamp: recon.reviewedAt.toISOString(),
    });

    return {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      humanDecision: decision,
      human_review_status: recon.humanReviewStatus,
      overrideReason: dto.overrideReason ?? '',
      reasonCategory: dto.reasonCategory ?? null,
      reviewedBy: reviewerId,
      reviewedAt: recon.reviewedAt.toISOString(),
      status: 'Reviewed',
      action: decision,
      denialRouted,
    };
  }

  /** Accept/Reject a pending cross-ERA match proposal (Assist/Shadow). */
  async reviewCrossEraSuggestion(
    caseId: string,
    dto: ReviewCrossEraSuggestionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
    loadReconFn?: (caseId: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ) {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.state.loadRecon(caseId, tenantId);
    const suggestion = this.crossEraSuggestion.findById(dto.suggestionId);
    if (!suggestion || suggestion.reconciliationId !== recon.id) {
      throw new NotFoundException(
        `Cross-ERA suggestion ${dto.suggestionId} not found for this reconciliation.`,
      );
    }

    const raw = String(dto.decision ?? '').toLowerCase().trim();
    const accepted = raw === 'accept' || raw === 'accepted';
    const rejected = raw === 'reject' || raw === 'rejected';
    if (!accepted && !rejected) {
      throw new BadRequestException('decision must be accept or reject.');
    }

    if (rejected) {
      this.crossEraSuggestion.markRejected(dto.suggestionId);
      recon.pendingCrossEraMatches = this.crossEraSuggestion.listPendingForRecon(recon.id);
      this.state.reconciliations.set(recon.id, recon);
      return {
        suggestionId: dto.suggestionId,
        status: 'rejected',
        pendingCount: recon.pendingCrossEraMatches.length,
      };
    }

    const remittance = this.state.remittances.get(suggestion.remittanceId);
    if (!remittance) {
      throw new NotFoundException(`Remittance ${suggestion.remittanceId} not found.`);
    }

    const proposal = this.crossEraSuggestion.proposalFromSuggestion(suggestion);
    const applied = this.crossEraMatcher.applyProposals(
      recon.claimId,
      suggestion.remittanceId,
      remittance.lines ?? [],
      [proposal],
    );
    this.execution.applyCrossEraApplications(tenantId, recon.claimId, applied.applications);

    const updatedRemittance = { ...remittance, lines: applied.lines };
    this.state.remittances.set(remittance.id, updatedRemittance);
    if (recon.remittanceId === remittance.id) {
      recon.remittance = updatedRemittance;
    }

    this.crossEraSuggestion.markAccepted(dto.suggestionId);
    recon.pendingCrossEraMatches = this.crossEraSuggestion.listPendingForRecon(recon.id);
    this.state.reconciliations.set(recon.id, recon);

    this.state.audits.push({
      tenantId,
      claimId: recon.claimId,
      actor: reviewerId,
      action: 'cross_era_match_accepted',
      suggestionId: dto.suggestionId,
      matchResult: suggestion.matchResult,
      paymentAed: suggestion.paymentAed,
      timestamp: new Date().toISOString(),
    });

    return {
      suggestionId: dto.suggestionId,
      status: 'accepted',
      matchResult: suggestion.matchResult,
      pendingCount: recon.pendingCrossEraMatches.length,
      varianceStatus: this.varianceManager.findVarianceForClaim(recon)?.status ?? null,
    };
  }

  listTrustCells(tenantId: string) {
    return this.graduation.listCells(tenantId);
  }

  listDivergences(tenantId: string, status?: string) {
    return this.graduation.listDivergences(tenantId, status);
  }

  getDivergence(tenantId: string, id: string) {
    return this.graduation.getDivergence(tenantId, id);
  }

  resolveDivergence(
    tenantId: string,
    id: string,
    body: { category: string; notes: string },
    resolvedBy: string,
  ) {
    return this.graduation.resolveDivergence(tenantId, id, {
      category: body.category,
      notes: body.notes,
      resolvedBy,
    });
  }

  listLearningEvents(tenantId: string, limit?: number) {
    return this.graduation.listLearningEvents(tenantId, limit);
  }

  async recordDivergence(
    tenantId: string,
    recon: ReconciliationEntity,
    reviewerId: string,
    notes: string,
    reasonCategory: string,
  ) {
    const row = {
      id: `div-${recon.id}-${Date.now()}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      agent: 'reconciliation',
      payer: recon.payerId,
      agentDecision: recon.decision ?? '',
      humanDecision: 'reject',
      reasonCategory,
      notes,
      status: 'OPEN',
      detectedAt: new Date().toISOString(),
      createdBy: reviewerId,
    };
    this.divergences.push(row);
    this.state.assertPersistAllowed(tenantId);
    await this.repo.createDivergenceRecord(tenantId, {
      caseId: recon.caseId,
      payer: recon.payerId,
      agentDecision: String(recon.decision ?? ''),
      humanDecision: 'reject',
      notes: `[${reasonCategory}] ${notes}`,
      reasonCategory,
      createdBy: reviewerId,
    });
  }
}
