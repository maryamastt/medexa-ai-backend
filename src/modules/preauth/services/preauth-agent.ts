import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { AgentRunService } from './agent-run.service';
import { AssessmentService } from './assessment.service';
import { ClinicalContextTool } from './clinical-context.tool';
import { FhirPacketService } from './fhir-packet.service';
import { NarrativeDraftService } from './narrative-draft.service';
import { PriorRequestXmlService } from './prior-request-xml.service';
import { ShadowGraduationService } from './shadow-graduation.service';
import { SubmissionService } from './submission.service';
import { KmsVaultService } from '../../../infrastructure/deidentification/kms-vault.service';
import { AgentAuthority } from '../../agents/domain/agent-authority';
import { AgentMode, narrowest } from '../constants/agent-mode';
import { parseAgentMode } from '../domain/shadow-graduation';
import {
  planIncludes,
  planPreauthRun,
  skipReason,
  type PlanGoals,
  type PreauthPlan,
} from '../domain/planner';

type Step = { tool: string; ok: boolean; detail?: string };

/**
 * Tool-using PreauthAgent — plan → act → observe.
 * Tools: assess → queryClinicalContext? → draftNarrative? → buildFhirClaim?
 *        → buildPriorRequestXml? → submit? → shadowCompare?
 * LLM never decides requirement / payerDecision.
 */
@Injectable()
export class PreauthAgent extends BaseAgent {
  readonly agentKey = 'preauth';

  constructor(
    private readonly assessment: AssessmentService,
    private readonly clinicalContext: ClinicalContextTool,
    private readonly narrative: NarrativeDraftService,
    private readonly fhirPacket: FhirPacketService,
    private readonly submission: SubmissionService,
    private readonly priorRequestXml: PriorRequestXmlService,
    private readonly shadowGraduation: ShadowGraduationService,
    private readonly agentRuns: AgentRunService,
    private readonly kmsVault: KmsVaultService,
  ) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const tenantId = String(input.tenantId ?? '');
    const serviceOrderId = String(input.serviceOrderId ?? '');
    const actor = String(input.actor ?? 'preauth-agent');
    /*
      Finding H26 / H21. The flag names here used to be `buildClaim` and
      `submit`, which `AgentRunDto` never sends — it sends `buildPacket` and
      `attemptSubmit`. Every packet-building and submission request through the
      typed endpoint therefore silently did nothing, and the only reason it was
      not noticed is that `mode` defaulted to Shadow, which skips submission
      anyway. Both spellings are accepted so a Step Functions state machine
      already emitting the old names keeps working.
    */
    const draftNarrative = Boolean(input.draftNarrative);
    const buildClaim = Boolean(input.buildPacket ?? input.buildClaim);
    const submit = Boolean(input.attemptSubmit ?? input.submit);
    const dryRunRequested = Boolean(input.dryRun);

    const steps: Step[] = [];
    if (!tenantId || !serviceOrderId) {
      return {
        agentKey: this.agentKey,
        status: 'FAILED',
        error: 'tenantId and serviceOrderId required',
        steps,
      };
    }

    /*
      Authority is *earned*, then optionally *narrowed*.

      The mode used to be `String(input.mode ?? 'Shadow')` — a caller-supplied
      string that decided whether the agent may transmit to a payer. It is now
      read from the (agent × payer) graduation cell, and a requested mode can
      only ever reduce it (`narrowest` returns the minimum). That asymmetry is
      the whole control: an operator can hold a well-performing agent back for a
      difficult payer, but no request body can promote one.
    */
    const payer = String(input.payer ?? '');
    const earned = await this.shadowGraduation.earnedMode(tenantId, payer);
    const requested = input.requestedMode
      ? parseAgentMode(String(input.requestedMode))
      : undefined;
    const effectiveMode = requested ? narrowest(earned.mode, requested) : earned.mode;
    const mode = effectiveMode;

    /*
      `dryRun` is answered before any tool runs, and before an agent run row is
      opened. A plan that had to execute in order to be inspected would not be a
      plan; this is also the cheapest way for an operator to find out what
      authority the agent currently holds for a payer.
    */
    /*
      One planner, two callers. `dryRun` returns the *same* function's output that
      the executor will consult, so the plan an operator inspects cannot disagree
      with the run that follows — the previous literal array had already drifted
      from the execution path over `submit`.
    */
    const goals: PlanGoals = {
      draftNarrative,
      buildClaim,
      submit,
      hasHumanDecision: Boolean(input.humanDecision),
    };

    if (dryRunRequested) {
      const plan = planPreauthRun(goals, mode);
      return {
        agentKey: this.agentKey,
        status: 'PLANNED',
        dryRun: true,
        mode,
        authority: {
          earnedMode: earned.mode,
          requestedMode: requested ?? null,
          effectiveMode: mode,
          reason: earned.reason,
        },
        plan: plan.steps.map((s) => s.tool),
        planDetail: plan,
        steps,
      };
    }

    const run = await this.agentRuns.start({
      tenantId,
      actor,
      mode,
    });

    const scopes = Array.isArray(input.principalScopes) ? input.principalScopes : [];
    const authority = new AgentAuthority(scopes as string[]);

    try {
      authority.assertAuthority('assess');
      const result = await this.assessment.assess({
        tenantId,
        serviceOrderId,
        actor,
      });
      steps.push({ tool: 'assess', ok: true, detail: result.merge.decisionCode });

      /*
        Observe, then replan. Everything below is driven by `plan`, not by the
        caller's flags: the determination is now known, so a goal that cannot
        succeed is declined here with a reason instead of failing downstream.
      */
      let plan: PreauthPlan = planPreauthRun(goals, mode, {
        assessment: {
          requirement: result.merge.requirement,
          decisionCode: result.merge.decisionCode,
          dryRun: Boolean(result.dryRun),
        },
      });

      if (planIncludes(plan, 'queryClinicalContext')) {
        try {
          authority.assertAuthority('queryClinicalContext');
          const evidence = await this.clinicalContext.query({
            tenantId,
            serviceOrderId,
          });
          steps.push({
            tool: 'queryClinicalContext',
            ok: evidence.found,
            detail: evidence.found
              ? `${evidence.hits.length} hits`
              : 'no structured evidence',
          });
        } catch (err) {
          steps.push({
            tool: 'queryClinicalContext',
            ok: false,
            detail: (err as Error).message,
          });
        }
      }

      let narrativeResult: Awaited<ReturnType<NarrativeDraftService['draft']>> | null =
        null;
      if (planIncludes(plan, 'draftNarrative')) {
        try {
          authority.assertAuthority('draftNarrative');
          narrativeResult = await this.narrative.draft({
            tenantId,
            serviceOrderId,
            actor,
          });
          steps.push({
            tool: 'draftNarrative',
            ok: true,
            detail: narrativeResult?.model?.stub ? 'stub' : 'bedrock',
          });
        } catch (err) {
          steps.push({
            tool: 'draftNarrative',
            ok: false,
            detail: (err as Error).message,
          });
        }
      }

      let claimPreview: { valid: boolean; use?: string } | null = null;
      let priorRequestPreview: { valid: boolean; priorRequestId?: string } | null =
        null;
      if (planIncludes(plan, 'buildFhirClaim')) {
        try {
          authority.assertAuthority('buildFhirClaim');
          const packet = await this.fhirPacket.build({
            tenantId,
            serviceOrderId,
          });
          claimPreview = {
            valid: packet.validation.valid,
            use: String(packet.claim.use ?? ''),
          };
          /*
            Second observation, second replan. Packet validity is the one fact
            that can withdraw a step already planned — an invalid packet makes
            `submit` pointless, and the payer would reject it anyway.
          */
          plan = planPreauthRun(
            goals,
            mode,
            {
              assessment: {
                requirement: result.merge.requirement,
                decisionCode: result.merge.decisionCode,
                dryRun: Boolean(result.dryRun),
              },
              packetValid: packet.validation.valid,
            },
          );
          steps.push({
            tool: 'buildFhirClaim',
            ok: packet.validation.valid,
            detail: packet.validation.valid
              ? 'WP-41 valid'
              : `${packet.validation.errors.length} errors`,
          });

          authority.assertAuthority('buildPriorRequestXml');
          const priorRequest = await this.priorRequestXml.buildFromOrder({
            tenantId,
            serviceOrderId,
          });
          priorRequestPreview = {
            valid: priorRequest.validation.valid,
            priorRequestId: priorRequest.priorRequestId,
          };
          steps.push({
            tool: 'buildPriorRequestXml',
            ok: priorRequest.validation.valid,
            detail: priorRequest.priorRequestId,
          });
        } catch (err) {
          steps.push({
            tool: 'buildFhirClaim',
            ok: false,
            detail: (err as Error).message,
          });
        }
      }

      let submitResult: Awaited<ReturnType<SubmissionService['submit']>> | null =
        null;
      /*
        Finding C4: there is no `hitlConfirmed` here any more. The agent does not
        pre-check human approval and cannot assert it — `SubmissionService.submit`
        reads the persisted `preauth_review` row and refuses without one. Letting
        the call through and reporting the refusal as a failed step is both more
        honest and harder to get wrong than duplicating the gate: a duplicated
        gate can drift from the real one, and the copy the agent holds is the one
        an attacker would try to satisfy.
      */
      if (planIncludes(plan, 'submit')) {
        try {
          authority.assertAuthority('submit');
          submitResult = await this.submission.submit({
            tenantId,
            serviceOrderId,
            actor,
          });
          steps.push({
            tool: 'submit',
            ok: true,
            detail: submitResult.transactionReference,
          });
        } catch (err) {
          steps.push({
            tool: 'submit',
            ok: false,
            detail: (err as Error).message,
          });
        }
      } else if (submit) {
        // The planner's own words, not a re-derived message — one source for why.
        steps.push({
          tool: 'submit',
          ok: false,
          detail: `Skipped — ${skipReason(plan, 'submit') ?? 'not planned'}`,
        });
      }

      let shadowResult: Awaited<
        ReturnType<ShadowGraduationService['recordFromAssessment']>
      > = null;
      if (planIncludes(plan, 'shadowCompare')) {
        try {
          authority.assertAuthority('shadowCompare');
          shadowResult = await this.shadowGraduation.recordFromAssessment({
            tenantId,
            caseId: (input.caseId as string | undefined) ?? null,
            payer: String(input.payer ?? ''),
            requirement: result.merge.requirement,
            humanDecision: String(input.humanDecision),
            // From the assessment, not the request body: the procedure a proposal
            // is grouped by must be the one the agent actually assessed.
            procedureCode: result.procedureCode ?? null,
          });
          if (shadowResult?.isDivergence) {
            steps.push({
              tool: 'shadowCompare',
              ok: false,
              detail: `Divergence recorded ${shadowResult.shadowComparisonId}`,
            });
          } else if (shadowResult?.persisted) {
            steps.push({
              tool: 'shadowCompare',
              ok: true,
              detail: `Graduation ${shadowResult.graduation?.mode}`,
            });
          }
        } catch (err) {
          steps.push({
            tool: 'shadowCompare',
            ok: false,
            detail: (err as Error).message,
          });
        }
      }

      const payload = {
        agentKey: this.agentKey,
        status: 'SUCCEEDED',
        mode,
        /*
          The authority decision is reported, not just applied. An operator
          asking "why did the agent not submit?" gets the statistic and the
          threshold rather than a bare mode string, which is the same
          reproducibility requirement HLD §7 places on rule decisions.
        */
        authority: {
          earnedMode: earned.mode,
          requestedMode: requested ?? null,
          effectiveMode: mode,
          reason: earned.reason,
        },
        agentRunId: run?.id ?? null,
        /*
          The plan travels with the result. `skipped` is the half that was
          previously unrecoverable: a run that produced no narrative used to look
          identical whether the agent decided one was meaningless or silently did
          nothing.
        */
        plan: {
          steps: plan.steps,
          skipped: plan.skipped,
          budget: plan.budget,
        },
        decisionCode: result.merge.decisionCode,
        recommendation: result.recommendation.action,
        narrativeDrafted: Boolean(narrativeResult),
        claimPreview,
        priorRequestPreview,
        submitted: Boolean(submitResult),
        steps,
        shadowGraduation: shadowResult,
      };

      const signature = await this.kmsVault.signPayload(JSON.stringify(payload));

      const finalResult = { ...payload, __signature: signature };

      await this.agentRuns.complete(run?.id, {
        status: 'Succeeded',
        steps,
        actor: 'Agent',
      });

      return finalResult;
    } catch (err) {
      await this.agentRuns.complete(run?.id, {
        status: 'Failed',
        steps,
        errorMessage: (err as Error).message,
        actor,
      });
      throw err;
    }
  }
}
