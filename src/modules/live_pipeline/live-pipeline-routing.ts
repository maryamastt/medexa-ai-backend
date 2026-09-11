import { InvestigationStatus } from '../reconciliation/enums';
import type { ReconAgentOutput } from '../reconciliation/contracts/recon-agent.contracts';
import type { ScrubResultDto } from '../claim-submission/dto/scrub-result.dto';
import type { StepRouting } from './live-pipeline.types';

type PreauthRouteInput = {
  decisionCode?: string | null;
  recommendation?: { action?: string } | null;
  status?: string;
};

export function routeFromPreauth(output: PreauthRouteInput): StepRouting {
  const decisionCode = String(output.decisionCode ?? '');
  const rec = output.recommendation as { action?: string } | string | null | undefined;
  const action =
    typeof rec === 'string' ? rec : String(rec?.action ?? '');

  if (
    decisionCode === 'BLOCKED_MISSING_INFORMATION' ||
    action === 'REQUEST_INFO'
  ) {
    return {
      takenRoute: 'doc_gate',
      nextStage: 'satisfy_docs',
      reason: 'preauth decisionCode or recommendation.action',
      flags: { decisionCode, recommendationAction: action },
    };
  }

  if (
    action === 'ESCALATE' ||
    action === 'HOLD' ||
    decisionCode === 'ESCALATION_REQUIRED' ||
    decisionCode === 'CONFLICTING_INFORMATION' ||
    decisionCode === 'RULE_NOT_AVAILABLE' ||
    decisionCode === 'BLOCKED_RULE_VIOLATION'
  ) {
    return {
      takenRoute: 'preauth_blocked',
      nextStage: null,
      reason: 'preauth blocked or escalated',
      flags: { decisionCode, recommendationAction: action },
    };
  }

  if (String(output.status ?? '').toUpperCase() === 'FAILED') {
    return {
      takenRoute: 'preauth_blocked',
      nextStage: null,
      reason: 'preauth agent status FAILED',
      flags: { status: output.status },
    };
  }

  return {
    takenRoute: 'preauth_clear',
    nextStage: 'claim_assembly',
    reason: 'preauth not blocked',
    flags: { decisionCode, recommendationAction: action },
  };
}

export function routeFromScrub(scrub: ScrubResultDto): StepRouting {
  if (!scrub.passed) {
    return {
      takenRoute: 'scrub_blocked',
      nextStage: null,
      reason: 'scrub.passed === false',
      flags: {
        scrubPassed: false,
        blockers: scrub.blockers,
        blockerCount: scrub.blockers?.length ?? 0,
      },
    };
  }
  return {
    takenRoute: 'scrub_clear',
    nextStage: 'submit_claim',
    reason: 'scrub passed',
    flags: { scrubPassed: true },
  };
}

export function routeFromRecon(agentOutput: ReconAgentOutput): StepRouting {
  const hasDenial =
    Boolean(agentOutput.actions?.denialHandoff) ||
    Boolean(agentOutput.actions?.varianceCase?.denialCodeId) ||
    String(agentOutput.decision).toUpperCase() === 'DENIED' ||
    String(agentOutput.decision).toUpperCase().includes('VARIANCE') ||
    String(agentOutput.rollup?.status).toUpperCase() === 'DENIED';

  if (hasDenial) {
    return {
      takenRoute: 'denials',
      nextStage: 'denials_appeals',
      reason: 'actions.denialHandoff present, denial code cited, or variance requiring appeal',
      flags: {
        denialHandoff: agentOutput.actions?.denialHandoff,
        varianceCase: agentOutput.actions?.varianceCase,
        rollup: agentOutput.rollup,
      },
    };
  }

  const investigationOpen =
    String(agentOutput.rollup?.investigationStatus ?? '').toUpperCase() ===
      InvestigationStatus.OPEN ||
    (agentOutput.exceptions?.some(
      (e) => String(e.status).toUpperCase() === 'OPEN',
    ) ??
      false);

  if (investigationOpen) {
    return {
      takenRoute: 'investigate',
      nextStage: null,
      reason: 'rollup.investigationStatus OPEN or open exceptions',
      flags: {
        investigationStatus: agentOutput.rollup?.investigationStatus,
        openExceptionCount: agentOutput.exceptions?.filter(
          (e) => String(e.status).toUpperCase() === 'OPEN',
        ).length,
        exceptions: agentOutput.exceptions,
        rollup: agentOutput.rollup,
        shouldPost: agentOutput.actions?.shouldPost,
        denialHandoff: agentOutput.actions?.denialHandoff,
      },
    };
  }

  if (agentOutput.actions?.shouldPost === true) {
    return {
      takenRoute: 'posted',
      nextStage: null,
      reason: 'actions.shouldPost === true',
      flags: {
        shouldPost: true,
        rollup: agentOutput.rollup,
        varianceCase: agentOutput.actions?.varianceCase,
      },
    };
  }

  return {
    takenRoute: 'unrouted',
    nextStage: null,
    reason: 'decision / recommendedAction only',
    flags: {
      decision: agentOutput.decision,
      recommendedAction: agentOutput.recommendedAction,
      rollup: agentOutput.rollup,
      actions: agentOutput.actions,
    },
  };
}
