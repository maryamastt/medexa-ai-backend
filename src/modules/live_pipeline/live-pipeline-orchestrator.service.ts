import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { VisitType } from '../eligibility/eligibility.types';
import type { AuthenticatedUser } from '../eligibility/eligibility.types';
import { EligibilityAgent } from '../eligibility/services/eligibility-agent';
import { PreauthAgent } from '../preauth/services/preauth-agent';
import { ClaimSubmissionService } from '../claim-submission/claim-submission.service';
import { SubmissionAgent } from '../claim-submission/services/submission-agent';
import { ReconciliationService } from '../reconciliation/reconciliation.service';
import { DEMO_RECONCILIATION_EXECUTION_CONTEXT } from '../reconciliation/reconciliation-execution-context';
import { AppealsAgent } from '../denials/services/appeals-agent';
import { DenialsService } from '../denials/denials.service';
import { AppealAuthor } from '../denials/denials.enums';
import { categoryForCode } from '../denials/denials.helpers';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { isUuid } from '../../common/tenancy/tenant-context';
import type { LivePipelineLabActor } from './live-pipeline-lab-actor';
import { actorAsEligibilityUser } from './live-pipeline-lab-actor';
import {
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_TENANT_ID,
  DEMO_RUN_CHECKIN_USER_ID,
  parseDemoRunState,
} from '../demo_run/demo-run.constants';
import { DemoCheckInService } from '../demo_run/services/demo-check-in.service';
import { DemoCaseBootstrapService } from '../demo_run/services/demo-case-bootstrap.service';
import { DemoAppealLoopService } from '../demo_run/services/demo-appeal-loop.service';
import { DemoRemittanceFactoryService } from '../demo_run/services/demo-remittance-factory.service';
import { upsertAgentDecision } from '../demo_run/services/agent-decision-recorder';
import {
  findDemoProfileByKey,
  type DemoPatientProfile,
  type DemoRemittanceKnobs,
} from '../demo_run/profiles/demo-patient-profiles';
import { resolveProfileKey } from './live-pipeline.constants';
import { LivePipelineRunStore } from './live-pipeline-run.store';
import {
  routeFromPreauth,
  routeFromRecon,
  routeFromScrub,
} from './live-pipeline-routing';
import {
  appendAttempt,
  buildPipelineStep,
  rulesFromEvaluation,
} from './live-pipeline-step.util';
import type {
  LiveAgentName,
  LivePipelineRun,
  LivePipelineStep,
} from './live-pipeline.types';
import type {
  ReconAgentDenialHandoff,
  ReconAgentOutput,
} from '../reconciliation/contracts/recon-agent.contracts';

function verbatim(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value ?? {})) as Record<string, unknown>;
}

function actorUser(actor: LivePipelineLabActor): AuthenticatedUser {
  return actorAsEligibilityUser(actor);
}

@Injectable()
export class LivePipelineOrchestratorService {
  private readonly logger = new Logger(LivePipelineOrchestratorService.name);

  constructor(
    private readonly store: LivePipelineRunStore,
    private readonly checkIn: DemoCheckInService,
    private readonly bootstrap: DemoCaseBootstrapService,
    private readonly appealLoop: DemoAppealLoopService,
    private readonly eraFactory: DemoRemittanceFactoryService,
    private readonly eligibilityAgent: EligibilityAgent,
    private readonly preauthAgent: PreauthAgent,
    private readonly claims: ClaimSubmissionService,
    private readonly submissionAgent: SubmissionAgent,
    private readonly reconciliation: ReconciliationService,
    private readonly appealsAgent: AppealsAgent,
    private readonly denialsService: DenialsService,
    private readonly prisma: PrismaService,
  ) {}

  startRun(
    scenario: string,
    tenantId = DEMO_RUN_TENANT_ID,
  ): LivePipelineRun {
    this.assertTenant(tenantId);
    const profileKey = resolveProfileKey(scenario);
    const profile = findDemoProfileByKey(profileKey);
    if (!profile) {
      throw new BadRequestException(`Unknown demo profile/scenario: ${scenario}`);
    }

    const run = this.store.create({
      tenantId,
      profileKey,
      scenario,
      status: 'AWAITING_ELIGIBILITY_CONFIRM',
    });
    run.awaitingAction = 'confirm_eligibility';
    return this.store.save(run);
  }

  async runEligibility(
    operationId: string,
    actor: LivePipelineLabActor,
  ): Promise<LivePipelineRun> {
    const run = this.store.get(operationId);
    const profile = this.profileOf(run);
    const user = actorUser(actor);
    const started = Date.now();

    const coverageId = await this.resolveCoverageId(run.tenantId, profile.emiratesId);
    const dept = `LiveLab ${run.profileKey} ${run.operationId.slice(0, 8)}`;

    const agentInput = {
      checkIn: {
        emiratesId: profile.emiratesId,
        coverageId,
        facilityId: DEMO_RUN_FACILITY_ID,
        department: dept,
        visitType: VisitType.WALK_IN,
        serviceType: profile.clinicalFacts.cptCode,
        serviceContextSource: 'MANUAL',
      },
      payerScenario: profile.payerMockKey,
    };

    let checkInBody: Record<string, unknown> = {};
    let agentOutput: Record<string, unknown> = {};
    let error: string | null = null;

    try {
      const { body } = await this.checkIn.registerVisit(
        run.tenantId,
        user,
        agentInput.checkIn as never,
        profile.payerMockKey,
      );
      checkInBody = body;
      const visitId = String(body.id ?? '');
      run.visitId = visitId;

      const eligibilityOp = body.eligibilityOperation as Record<string, unknown> | null;
      const eligibilityCheckId = String(eligibilityOp?.id ?? '');
      const outcome = String(eligibilityOp?.outcome ?? '');

      const eaInput = {
        tenantId: run.tenantId,
        payer: profile.payerMockKey,
        serviceDate: String(body.registeredOn ?? new Date().toISOString().slice(0, 10)),
        registeredOn: String(body.registeredOn ?? new Date().toISOString().slice(0, 10)),
        outcome,
        authRequired: eligibilityOp?.authRequired,
        department: dept,
        eligibilityCheckId,
      };

      agentOutput = verbatim(await this.eligibilityAgent.run(eaInput));
      agentOutput.eligibilityOperation = eligibilityOp ?? null;

      const evaluation = (agentOutput.evaluation ?? {}) as {
        matchedRuleIds?: string[];
        reasons?: string[];
        outcome?: string;
      };

      const step = buildPipelineStep({
        agent: 'ELIGIBILITY',
        input: { ...eaInput, checkIn: agentInput.checkIn },
        output: { eligibilityResult: eligibilityOp, agentEvaluation: agentOutput },
        decision: outcome || String(evaluation.outcome ?? 'UNKNOWN'),
        narrative:
          evaluation.reasons?.[0] ??
          String(eligibilityOp?.explanation ?? 'Eligibility agent evaluated coverage.'),
        rules: rulesFromEvaluation(evaluation),
        durationMs: Date.now() - started,
      });

      run.steps.push(step);
      run.attempts = appendAttempt(run.attempts, step);
      run.status = 'AWAITING_ELIGIBILITY_CONFIRM';
      run.awaitingAction = 'confirm_eligibility';
    } catch (err) {
      error = pipelineErrorMessage(err);
      const step = buildPipelineStep({
        agent: 'ELIGIBILITY',
        input: verbatim(agentInput),
        output: agentOutput,
        decision: 'FAILED',
        narrative: error,
        error,
        durationMs: Date.now() - started,
      });
      run.steps.push(step);
      run.status = 'FAILED';
      run.error = error;
      run.awaitingAction = undefined;
      run.finalStatus = 'failed';
    }

    return this.store.save(run);
  }

  async confirmEligibility(
    operationId: string,
    actor: LivePipelineLabActor,
  ): Promise<LivePipelineRun> {
    const run = this.store.get(operationId);
    if (run.status !== 'AWAITING_ELIGIBILITY_CONFIRM') {
      throw new BadRequestException(`Run ${operationId} is not awaiting eligibility confirm`);
    }

    const profile = this.profileOf(run);
    const eligibilityStep = run.steps.find((s) => s.agent === 'ELIGIBILITY');
    const eligOut = eligibilityStep?.data.output_payload as Record<string, unknown> | undefined;
    const eligibilityOp = (eligOut?.eligibilityResult ?? {}) as Record<string, unknown>;
    const visitId = run.visitId ?? String(eligibilityOp.visitId ?? '');
    const eligibilityCheckId = String(eligibilityOp.id ?? '');
    const outcome = String(eligibilityOp.outcome ?? '');

    const boot = await this.bootstrap.onEligibilityCompleted({
      tenantId: run.tenantId,
      visitId,
      eligibilityCheckId,
      outcome,
      emiratesId: profile.emiratesId,
      skipAgentOrchestrator: true,
    });

    if (!boot.caseId) {
      run.status = 'FAILED';
      run.error = `Eligibility outcome ${outcome} did not bootstrap a case`;
      run.finalStatus = 'failed';
      return this.store.save(run);
    }

    run.caseId = boot.caseId;
    run.serviceOrderId = await this.resolveServiceOrderId(run.tenantId, visitId);

    return this.runPreauthAndMaybeClaims(run, actor, false);
  }

  async satisfyDocs(operationId: string, labActor: LivePipelineLabActor): Promise<LivePipelineRun> {
    const run = this.store.get(operationId);
    if (run.status !== 'AWAITING_DOC_SATISFACTION') {
      throw new BadRequestException(`Run ${operationId} is not awaiting doc satisfaction`);
    }
    if (!run.caseId) throw new BadRequestException('Case not bootstrapped');

    await this.appealLoop.satisfyClinicalDocs(run.caseId, run.tenantId);
    return this.runPreauthAndMaybeClaims(run, labActor, true);
  }

  async submitClaim(operationId: string, labActor: LivePipelineLabActor): Promise<LivePipelineRun> {
    const run = this.store.get(operationId);
    if (run.status !== 'AWAITING_SUBMIT') {
      throw new BadRequestException(`Run ${operationId} is not awaiting submit`);
    }
    if (!run.caseId) throw new BadRequestException('Case not bootstrapped');

    const caseId = run.caseId;
    const tenantId = run.tenantId;
    const actorId = labActor.subject;
    const profile = this.profileOf(run);

    // Submit + acknowledge via SubmissionAgent (verbatim I/O)
    const submitStarted = Date.now();
    let submitOutput: Record<string, unknown> = {};
    try {
      const submitInput = { caseId, tenantId, actor: actorId, action: 'submit' };
      const submitResult = await this.submissionAgent.run(submitInput);
      const ackInput = { caseId, tenantId, actor: actorId, action: 'acknowledge' };
      const ackResult = await this.submissionAgent.run(ackInput);
      submitOutput = verbatim({ submit: submitResult, acknowledge: ackResult });

      const claimStep = buildPipelineStep({
        agent: 'CLAIM_SUBMISSION',
        input: { submit: submitInput, acknowledge: ackInput },
        output: submitOutput,
        decision: 'Acknowledged',
        narrative: 'Claim submitted and acknowledged via SubmissionAgent.',
        evidence: {
          submissionId: String(
            (ackResult as { submissionId?: string | null }).submissionId ?? '',
          ) || undefined,
        },
        durationMs: Date.now() - startedMs(submitStarted),
        attempt: (run.attempts.CLAIM_SUBMISSION?.length ?? 0) + 1,
      });
      run.steps.push(claimStep);
      run.attempts = appendAttempt(run.attempts, claimStep);
    } catch (err) {
      const msg = pipelineErrorMessage(err);
      const failStep = buildPipelineStep({
        agent: 'CLAIM_SUBMISSION',
        input: { caseId, tenantId, actor: actorId },
        output: submitOutput,
        decision: 'FAILED',
        narrative: msg,
        error: msg,
        durationMs: Date.now() - submitStarted,
      });
      run.steps.push(failStep);
      run.status = 'FAILED';
      run.error = msg;
      run.finalStatus = 'failed';
      return this.store.save(run);
    }

    // ERA artifact (input only — not an agent)
    const state = parseDemoRunState(
      (await this.prisma.case.findFirst({ where: { id: caseId, tenantId } }))?.overrideReason,
    );
    const knobIndex = Math.min(
      state?.eraIteration ?? 0,
      profile.remittanceKnobSets.length - 1,
    );
    const knobs = profile.remittanceKnobSets[knobIndex];
    const eraDto = await this.eraFactory.buildFromClaim(caseId, tenantId, knobs);
    run.eraArtifact = verbatim(eraDto);

    // Reconciliation ingest
    const reconStarted = Date.now();
    let ingestResult: Record<string, unknown> = {};
    try {
      ingestResult = verbatim(
        await this.reconciliation.ingestRemittance(
          { ...eraDto, forceApplySideEffects: true },
          tenantId,
          DEMO_RECONCILIATION_EXECUTION_CONTEXT,
        ),
      );
    } catch (err) {
      const msg = pipelineErrorMessage(err);
      const failStep = buildPipelineStep({
        agent: 'RECONCILIATION',
        input: { remittanceIngestDto: eraDto },
        output: ingestResult,
        decision: 'FAILED',
        narrative: msg,
        error: msg,
        durationMs: Date.now() - reconStarted,
      });
      run.steps.push(failStep);
      run.status = 'FAILED';
      run.error = msg;
      run.finalStatus = 'failed';
      return this.store.save(run);
    }

    const { agentOutput, agentInput, evidence } = this.mergeReconCapture(
      ingestResult,
      await this.loadReconCapture(caseId, tenantId, verbatim(eraDto)),
      verbatim(eraDto),
    );
    const routing = routeFromRecon(agentOutput);

    const reconStep = buildPipelineStep({
      agent: 'RECONCILIATION',
      input: agentInput,
      output: verbatim(agentOutput),
      decision: String(agentOutput.decision ?? ingestResult.decision ?? 'UNKNOWN'),
      narrative: String(agentOutput.explanation ?? ingestResult.explanation ?? ''),
      routing,
      evidence,
      eraArtifact: run.eraArtifact,
      rules: (agentOutput.citedRuleIds ?? []).map((id) => ({
        name: id,
        status: 'CITED',
        details: String(agentOutput.recommendedAction ?? ''),
      })),
      durationMs: Date.now() - reconStarted,
    });
    run.steps.push(reconStep);
    run.attempts = appendAttempt(run.attempts, reconStep);

    const handoff =
      agentOutput.actions?.denialHandoff ??
      ((ingestResult.actions as { denialHandoff?: ReconAgentDenialHandoff } | undefined)
        ?.denialHandoff ??
        null);
    // Live lab: underpay ERA (payRatio < 1) must exercise AppealsAgent even when
    // recon investigation gate cleared denialHandoff (WP-86).
    const payRatio = knobs?.payRatio ?? 1;
    const demoUnderpay = payRatio < 1;
    const shouldRouteDenials =
      routing.takenRoute === 'denials' || demoUnderpay;

    if (shouldRouteDenials) {
      this.logger.log(
        `Live lab denials for case ${caseId} route=${routing.takenRoute} underpay=${demoUnderpay}`,
      );
      await this.runDenialAppealStage(run, {
        caseId,
        tenantId,
        ingestResult,
        handoff,
        knobs,
        routingFlags: routing.flags,
      });
      run.status = 'COMPLETE';
      run.awaitingAction = undefined;
      run.finalStatus = 'denials';
      return this.store.save(run);
    }

    if (routing.takenRoute === 'investigate') {
      const blocked = buildPipelineStep({
        agent: 'DENIAL_APPEAL',
        input: { routing: routing.takenRoute },
        output: { status: 'BLOCKED' },
        decision: 'BLOCKED',
        narrative:
          'Reconciliation left investigation open — denial/appeal deferred until variance is cleared.',
        durationMs: 0,
      });
      run.steps.push(blocked);
      run.attempts = appendAttempt(run.attempts, blocked);
      run.status = 'AWAITING_INVESTIGATION';
      run.awaitingAction = undefined;
      run.finalStatus = 'investigate';
      return this.store.save(run);
    }

    // Non-denial branch: 100% paid — emit DENIAL_APPEAL as NOT_REQUIRED (agent 5 always present)
    const clearStep = buildPipelineStep({
      agent: 'DENIAL_APPEAL',
      input: { routing: routing.takenRoute },
      output: { status: 'CLEARED' },
      decision: 'NOT_REQUIRED',
      narrative: 'Remittance paid or reconciled without actionable denial. No appeal required.',
      durationMs: 0,
    });
    run.steps.push(clearStep);
    run.attempts = appendAttempt(run.attempts, clearStep);

    run.status = 'COMPLETE';
    run.awaitingAction = undefined;
    run.finalStatus = routing.takenRoute === 'posted' ? 'posted' : 'complete';
    return this.store.save(run);
  }

  /**
   * Always appends a DENIAL_APPEAL step (draft / failed / skipped).
   * Each DB attempt uses its own runWithTenant — never catch-and-continue in one tx.
   */
  private async runDenialAppealStage(
    run: LivePipelineRun,
    ctx: {
      caseId: string;
      tenantId: string;
      ingestResult: Record<string, unknown>;
      handoff: ReconAgentDenialHandoff | null;
      knobs?: DemoRemittanceKnobs;
      routingFlags: Record<string, unknown>;
    },
  ): Promise<void> {
    const { caseId, tenantId, ingestResult, handoff, knobs, routingFlags } = ctx;
    let denialCaseId: string | null = null;
    let materializeError: string | null = null;

    const attempts: Array<() => Promise<string>> = [
      // Direct create first — fewest FK/variance failure modes
      () =>
        this.prisma.runWithTenant({ tenantId }, async () =>
          this.materializeDenialDirect(caseId, tenantId, handoff, knobs, ingestResult),
        ),
      () =>
        this.prisma.runWithTenant({ tenantId }, async () =>
          this.resolveDenialCaseId(caseId, tenantId, ingestResult, handoff, knobs),
        ),
    ];

    for (const attempt of attempts) {
      try {
        denialCaseId = await attempt();
        if (denialCaseId) break;
      } catch (err) {
        materializeError = pipelineErrorMessage(err);
        this.logger.warn(`denial materialize attempt failed: ${materializeError}`);
      }
    }

    if (denialCaseId) {
      await this.runAppeals(run, denialCaseId);
      return;
    }

    const msg =
      materializeError ??
      `Recon routed to denials but no DenialCase for case ${caseId}`;
    this.logger.warn(msg);
    const skipStep = buildPipelineStep({
      agent: 'DENIAL_APPEAL',
      input: { caseId, routing: routingFlags, handoff },
      output: {},
      decision: 'SKIPPED',
      narrative: msg,
      error: msg,
      durationMs: 0,
    });
    run.steps.push(skipStep);
    run.attempts = appendAttempt(run.attempts, skipStep);
  }

  getRun(operationId: string): LivePipelineRun {
    return this.store.get(operationId);
  }

  private async runPreauthAndMaybeClaims(
    run: LivePipelineRun,
    actor: LivePipelineLabActor,
    isRetry: boolean,
  ): Promise<LivePipelineRun> {
    const profile = this.profileOf(run);
    const serviceOrderId = run.serviceOrderId ?? (await this.resolveServiceOrderId(
      run.tenantId,
      run.visitId ?? '',
    ));
    run.serviceOrderId = serviceOrderId;

    const kase = await this.prisma.case.findFirst({
      where: { id: run.caseId!, tenantId: run.tenantId },
      include: { payer: true },
    });
    const payer = kase?.payer?.payerCode ?? profile.payerMockKey;

    const preauthInput = {
      tenantId: run.tenantId,
      serviceOrderId,
      payer,
      actor: actor.subject,
      principalScopes: actor.scopes,
      draftNarrative: true,
      buildPacket: true,
    };

    const started = Date.now();
    let preauthOutput: Record<string, unknown> = {};
    try {
      await this.prisma.runWithTenant({ tenantId: run.tenantId }, async () => {
        preauthOutput = verbatim(await this.preauthAgent.run(preauthInput));
      });
    } catch (err) {
      const msg = pipelineErrorMessage(err);
      const failStep = buildPipelineStep({
        agent: 'PRE_AUTH',
        input: verbatim(preauthInput),
        output: preauthOutput,
        decision: 'FAILED',
        narrative: msg,
        error: msg,
        durationMs: Date.now() - started,
        attempt: (run.attempts.PRE_AUTH?.length ?? 0) + 1,
      });
      run.steps.push(failStep);
      run.attempts = appendAttempt(run.attempts, failStep);
      run.status = 'HALTED_PREAUTH';
      run.error = msg;
      run.finalStatus = 'failed';
      run.awaitingAction = undefined;
      return this.store.save(run);
    }

    const routing = routeFromPreauth(preauthOutput);
    const attemptNum = (run.attempts.PRE_AUTH?.length ?? 0) + 1;
    const preauthStep = buildPipelineStep({
      agent: 'PRE_AUTH',
      input: verbatim(preauthInput),
      output: preauthOutput,
      decision: String(preauthOutput.decisionCode ?? preauthOutput.status ?? 'UNKNOWN'),
      narrative: String(
        (preauthOutput.recommendation as string | undefined) ??
          'Preauth agent completed assessment.',
      ),
      routing,
      evidence: {
        agentRunId: preauthOutput.agentRunId ? String(preauthOutput.agentRunId) : undefined,
      },
      rules: [],
      aiReasoning: {
        narrativeDrafted: preauthOutput.narrativeDrafted,
        authority: preauthOutput.authority,
        plan: preauthOutput.plan,
      },
      durationMs: Date.now() - started,
      attempt: attemptNum,
    });
    run.steps.push(preauthStep);
    run.attempts = appendAttempt(run.attempts, preauthStep);

    if (routing.takenRoute === 'doc_gate') {
      run.status = 'AWAITING_DOC_SATISFACTION';
      run.awaitingAction = 'satisfy_docs';
      return this.store.save(run);
    }

    if (routing.takenRoute === 'preauth_blocked') {
      run.status = 'HALTED_PREAUTH';
      run.awaitingAction = undefined;
      run.finalStatus = 'preauth_blocked';
      return this.store.save(run);
    }

    return this.runClaimAssembly(run, actor, isRetry);
  }

  private async runClaimAssembly(
    run: LivePipelineRun,
    labActor: LivePipelineLabActor,
    _isRetry: boolean,
  ): Promise<LivePipelineRun> {
    if (!run.caseId) throw new BadRequestException('Case not bootstrapped');
    const caseId = run.caseId;
    const tenantId = run.tenantId;
    const actorId = labActor.subject;
    const started = Date.now();

    const assembleInput = { caseId, actor: actorId, tenantId };
    let assembleOutput: Record<string, unknown> = {};
    let scrubOutput: Record<string, unknown> = {};

    try {
      const assembled = await this.claims.assemble(caseId, actorId, tenantId);
      assembleOutput = verbatim(assembled);
      scrubOutput = verbatim(await this.claims.runScrub(caseId, actorId, tenantId));
    } catch (err) {
      const msg = pipelineErrorMessage(err);
      const failStep = buildPipelineStep({
        agent: 'CLAIM_SUBMISSION',
        input: assembleInput,
        output: { assembled: assembleOutput, scrub: scrubOutput },
        decision: 'FAILED',
        narrative: msg,
        error: msg,
        durationMs: Date.now() - started,
        attempt: (run.attempts.CLAIM_SUBMISSION?.length ?? 0) + 1,
      });
      run.steps.push(failStep);
      run.attempts = appendAttempt(run.attempts, failStep);
      run.status = 'HALTED_SCRUB';
      run.error = msg;
      run.finalStatus = 'failed';
      run.awaitingAction = undefined;
      return this.store.save(run);
    }

    const scrub = scrubOutput as { passed?: boolean };
    const routing = routeFromScrub(scrubOutput as never);
    const claimStep = buildPipelineStep({
      agent: 'CLAIM_SUBMISSION',
      input: assembleInput,
      output: { assembled: assembleOutput, scrub: scrubOutput },
      decision: scrub.passed ? 'ScrubPassed' : 'ScrubBlocked',
      narrative: scrub.passed
        ? 'Claim assembled and BRVR scrub passed.'
        : `BRVR scrub blocked (${(scrubOutput as { blockers?: unknown[] }).blockers?.length ?? 0} blockers).`,
      routing,
      durationMs: Date.now() - started,
      attempt: (run.attempts.CLAIM_SUBMISSION?.length ?? 0) + 1,
    });
    run.steps.push(claimStep);
    run.attempts = appendAttempt(run.attempts, claimStep);

    if (routing.takenRoute === 'scrub_blocked') {
      run.status = 'HALTED_SCRUB';
      run.awaitingAction = undefined;
      run.finalStatus = 'scrub_blocked';
      return this.store.save(run);
    }

    run.status = 'AWAITING_SUBMIT';
    run.awaitingAction = 'submit_claim';
    return this.store.save(run);
  }

  private async runAppeals(run: LivePipelineRun, denialCaseId: string): Promise<void> {
    const started = Date.now();
    const input = { denialCaseId };
    this.logger.log(`[DENIAL_APPEAL] Invoking AppealsAgent for denialCase=${denialCaseId}`);
    let output: Record<string, unknown> = {};
    try {
      await this.prisma.runWithTenant({ tenantId: run.tenantId }, async () => {
        output = verbatim(await this.appealsAgent.run(input));
      });
      this.logger.log(
        `[DENIAL_APPEAL] AppealsAgent completed: status=${String(output.status ?? '')} appealId=${String(output.appealId ?? '')}`,
      );
    } catch (err) {
      const msg = pipelineErrorMessage(err);
      this.logger.error(`[DENIAL_APPEAL] AppealsAgent failed: ${msg}`);
      const failStep = buildPipelineStep({
        agent: 'DENIAL_APPEAL',
        input: verbatim(input),
        output,
        decision: 'FAILED',
        narrative: msg,
        error: msg,
        durationMs: Date.now() - started,
      });
      run.steps.push(failStep);
      run.attempts = appendAttempt(run.attempts, failStep);
      return;
    }

    const step = buildPipelineStep({
      agent: 'DENIAL_APPEAL',
      input: verbatim(input),
      output,
      decision: String(output.status ?? 'DRAFT'),
      narrative: 'Appeals agent pipeline completed.',
      evidence: {
        denialCaseId,
        appealId: output.appealId ? String(output.appealId) : undefined,
      },
      aiReasoning: {
        appealDraft: output.appealDraft,
      },
      durationMs: Date.now() - started,
    });
    run.steps.push(step);
    run.attempts = appendAttempt(run.attempts, step);

    if (this.prisma?.enabled) {
      try {
        const denial = await this.prisma.denialCase.findFirst({
          where: { id: denialCaseId },
        });
        if (denial?.caseId) {
          await upsertAgentDecision(this.prisma, {
            seed: `pipeline-appeal:${run.operationId}:${denialCaseId}`,
            tenantId: run.tenantId,
            caseId: denial.caseId,
            agent: 'appeals',
            decision: String(output.status ?? 'DRAFT'),
            explanation: 'Appeals agent pipeline completed. Appeal letter drafted.',
            ruleCited: denial.denialCodeId,
            readinessScore: 85,
            inputsRef: {
              denialCaseId,
              appealId: output.appealId,
              status: output.status,
            },
          });
        }
      } catch (err) {
        this.logger.warn(`Failed to persist appeals AgentDecision: ${err}`);
      }
    }
  }

  private mergeReconCapture(
    ingestResult: Record<string, unknown>,
    capture: {
      agentOutput: ReconAgentOutput;
      agentInput: Record<string, unknown>;
      evidence: LivePipelineStep['data']['evidence'];
    },
    eraDto: Record<string, unknown>,
  ): {
    agentOutput: ReconAgentOutput;
    agentInput: Record<string, unknown>;
    evidence: LivePipelineStep['data']['evidence'];
  } {
    const ingestActions = ingestResult.actions as ReconAgentOutput['actions'] | undefined;
    const ingestCited = (ingestResult.citedRuleIds ?? ingestResult.cited_rule_ids) as
      | string[]
      | undefined;

    const agentOutput: ReconAgentOutput = {
      ...capture.agentOutput,
      agentKey: 'reconciliation',
      decision: String(ingestResult.decision ?? capture.agentOutput.decision ?? ''),
      explanation: String(ingestResult.explanation ?? capture.agentOutput.explanation ?? ''),
      recommendedAction: String(
        ingestResult.recommendedAction ??
          ingestResult.recommended_action ??
          capture.agentOutput.recommendedAction ??
          '',
      ),
      citedRuleIds: ingestCited?.length ? ingestCited : capture.agentOutput.citedRuleIds,
      confidence: Number(ingestResult.confidence ?? capture.agentOutput.confidence ?? 0),
      actions: ingestActions ?? capture.agentOutput.actions,
    };

    return {
      agentOutput,
      agentInput: capture.agentInput ?? { remittanceIngestDto: eraDto },
      evidence: capture.evidence,
    };
  }

  private async loadReconCapture(
    caseId: string,
    tenantId: string,
    eraDto: Record<string, unknown>,
  ): Promise<{
    agentOutput: ReconAgentOutput;
    agentInput: Record<string, unknown>;
    evidence: LivePipelineStep['data']['evidence'];
  }> {
    const reconciliation = await this.prisma.reconciliation.findFirst({
      where: { caseId, tenantId },
      orderBy: { createdAt: 'desc' },
      include: { exceptions: true },
    });
    const agentDecision = await this.prisma.agentDecision.findFirst({
      where: { caseId, tenantId, agent: 'reconciliation' },
      orderBy: { createdAt: 'desc' },
    });
    const inputsRef = (agentDecision?.inputsRef ?? {}) as Record<string, unknown>;
    const citedRuleIds = Array.isArray(inputsRef.citedRuleIds)
      ? (inputsRef.citedRuleIds as string[])
      : [];

    const agentOutput: ReconAgentOutput = {
      agentKey: 'reconciliation',
      decision: String(agentDecision?.decision ?? ''),
      explanation: String(agentDecision?.explanation ?? ''),
      recommendedAction: String(inputsRef.recommendedAction ?? ''),
      citedRuleIds,
      confidence: Number(inputsRef.confidence ?? 0),
      rollup: (inputsRef.rollup ?? {}) as ReconAgentOutput['rollup'],
      lines: [],
      exceptions: (reconciliation?.exceptions ?? []).map((e) => ({
        kind: e.kind,
        activityId: e.activityId,
        status: e.status,
      })),
      actions: (inputsRef.actions ?? {
        shouldPost: false,
        varianceCase: null,
        denialHandoff: null,
      }) as ReconAgentOutput['actions'],
    };

    return {
      agentOutput,
      agentInput: { remittanceIngestDto: eraDto },
      evidence: {
        reconciliationId: reconciliation?.id,
        agentDecisionId: agentDecision?.id,
        varianceId: undefined,
      },
    };
  }

  private async resolveDenialCaseId(
    caseId: string,
    tenantId: string,
    ingestResult?: Record<string, unknown>,
    handoff?: ReconAgentDenialHandoff | null,
    knobs?: DemoRemittanceKnobs,
  ): Promise<string> {
    // 1) Honor ingest id only if it actually exists in DB (skip ephemeral echo ids)
    const fromIngest =
      typeof ingestResult?.denialCaseId === 'string'
        ? ingestResult.denialCaseId
        : typeof ingestResult?.denial_id === 'string'
          ? ingestResult.denial_id
          : null;
    if (fromIngest && isUuid(fromIngest)) {
      const persisted = await this.prisma.db.denialCase.findFirst({
        where: { id: fromIngest, tenantId, deletedAt: null },
      });
      if (persisted) return persisted.id;
    }

    // 2) Existing denial for this case / claim
    const existing = await this.prisma.db.denialCase.findFirst({
      where: { tenantId, caseId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (existing) return existing.id;

    const submission = await this.prisma.db.claimSubmission.findFirst({
      where: { caseId, tenantId },
      orderBy: { createdAt: 'desc' },
    });
    if (submission) {
      const byClaim = await this.prisma.db.denialCase.findFirst({
        where: { claimId: submission.claimId, tenantId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (byClaim) return byClaim.id;
    }

    // 3) Single write path — no catch-and-continue (aborts the interactive tx).
    // Skip varianceId so ensureDenialFromHandoff does not risk a mid-tx FK failure.
    const effectiveHandoff =
      handoff ??
      (await this.synthesizeDemoHandoff(caseId, tenantId, submission?.claimId, knobs, ingestResult));
    if (!effectiveHandoff) {
      throw new BadRequestException(
        `No denial handoff for case ${caseId} (payRatio=${knobs?.payRatio ?? 'n/a'})`,
      );
    }
    return this.denialsService.ensureDenialFromHandoff({
      tenantId,
      handoff: effectiveHandoff,
      varianceId: null,
    });
  }

  /** Last-resort DenialCase + Appeal create in a fresh tenant transaction. */
  private async materializeDenialDirect(
    caseId: string,
    tenantId: string,
    handoff: ReconAgentDenialHandoff | null | undefined,
    knobs: DemoRemittanceKnobs | undefined,
    ingestResult?: Record<string, unknown>,
  ): Promise<string> {
    const submission = await this.prisma.db.claimSubmission.findFirst({
      where: { caseId, tenantId },
      orderBy: { createdAt: 'desc' },
    });
    const effectiveHandoff =
      handoff ??
      (await this.synthesizeDemoHandoff(caseId, tenantId, submission?.claimId, knobs, ingestResult));

    const kase = await this.prisma.db.case.findFirst({
      where: { id: caseId, tenantId },
      include: { payer: true, serviceLines: true },
    });
    let payerDbId = kase?.payerId;
    if (!payerDbId) {
      const payer = await this.prisma.db.payer.findFirst();
      payerDbId = payer?.id;
    }
    if (!payerDbId) {
      throw new BadRequestException(`No payer for case ${caseId} — cannot create DenialCase`);
    }

    const claimId =
      effectiveHandoff?.claimId ||
      submission?.claimId ||
      kase?.caseRef ||
      `CLM-${caseId.slice(0, 8)}`;
    const denialCode = knobs?.denialCode || effectiveHandoff?.denialCode || 'PRCE-002';
    const billed = (kase?.serviceLines ?? []).reduce(
      (sum, line) => sum + Number(line.netAed.toString()),
      0,
    );
    const amountAed =
      effectiveHandoff?.amountAed ??
      (knobs && knobs.payRatio < 1
        ? Math.round(billed * (1 - knobs.payRatio) * 100) / 100 || 350
        : 350);

    await this.prisma.db.denialCode.upsert({
      where: { code: denialCode },
      create: {
        code: denialCode,
        description: denialCode,
        family: categoryForCode(denialCode),
      },
      update: {},
    });

    const created = await this.prisma.db.denialCase.create({
      data: {
        tenantId,
        caseId,
        claimId,
        payerId: payerDbId,
        denialCodeId: denialCode,
        rootCause: categoryForCode(denialCode),
        amountAed,
        deadlineAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        status: 'DRAFT',
        fwaFlag: false,
      },
    });
    await this.prisma.db.appeal.create({
      data: {
        tenantId,
        denialCaseId: created.id,
        status: 'DRAFT',
        draftedBy: AppealAuthor.AGENT,
        evidence: [],
      },
    });
    return created.id;
  }

  private async synthesizeDemoHandoff(
    caseId: string,
    tenantId: string,
    claimId: string | undefined,
    knobs: DemoRemittanceKnobs | undefined,
    ingestResult?: Record<string, unknown>,
  ): Promise<ReconAgentDenialHandoff | null> {
    if (!knobs || knobs.payRatio >= 1) return null;

    const kase = await this.prisma.db.case.findFirst({
      where: { id: caseId, tenantId },
      include: { payer: true, serviceLines: true },
    });
    if (!kase) return null;

    const billed = (kase.serviceLines ?? []).reduce(
      (sum, line) => sum + Number(line.netAed.toString()),
      0,
    );
    const paid = Math.round(billed * knobs.payRatio * 100) / 100;
    const amountAed = Math.max(0, billed - paid);
    const remittanceId =
      typeof ingestResult?.remittanceId === 'string'
        ? ingestResult.remittanceId
        : `demo-rem-${caseId.slice(0, 8)}`;

    return {
      claimId: claimId ?? kase.caseRef,
      caseId,
      payerId: kase.payerId,
      amountAed: amountAed || billed || 350,
      denialCode: knobs.denialCode ?? 'PRCE-002',
      denialReason: knobs.denialCode
        ? `Underpayment with denial code ${knobs.denialCode}`
        : 'Genuine underpayment shortfall (live lab)',
      reasonCode: knobs.denialCode ? 'GENUINE_UNDERPAYMENT' : 'PAYER_ERROR',
      remittanceId,
    };
  }

  private async resolveServiceOrderId(tenantId: string, visitId: string): Promise<string> {
    const order = await this.prisma.serviceOrder.findFirst({
      where: { tenantId, visitId },
      orderBy: { createdAt: 'desc' },
    });
    if (!order) throw new BadRequestException(`No service order for visit ${visitId}`);
    return order.id;
  }

  private async resolveCoverageId(tenantId: string, emiratesId: string): Promise<string> {
    const patient = await this.prisma.patient.findFirst({
      where: { tenantId, emiratesId, deletedAt: null },
      include: { coverages: { where: { deletedAt: null }, take: 1 } },
    });
    const coverageId = patient?.coverages[0]?.id;
    if (!coverageId) {
      throw new BadRequestException(
        `No coverage for ${emiratesId} — run npm run seed:demo-run`,
      );
    }
    return coverageId;
  }

  private profileOf(run: LivePipelineRun): DemoPatientProfile {
    const profile = findDemoProfileByKey(run.profileKey);
    if (!profile) throw new BadRequestException(`Profile ${run.profileKey} not found`);
    return profile;
  }

  private assertTenant(tenantId: string): void {
    if (tenantId !== DEMO_RUN_TENANT_ID) {
      throw new ForbiddenException('Live pipeline requires the demo tenant');
    }
  }
}

function startedMs(started: number): number {
  return Date.now() - started;
}

/** Nest HttpException.message is often the class name ("Eligibility Error"); prefer body.message. */
function pipelineErrorMessage(err: unknown): string {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    if (typeof body === 'string' && body.trim()) return body;
    if (body && typeof body === 'object') {
      const obj = body as Record<string, unknown>;
      const nested = obj.error;
      if (nested && typeof nested === 'object') {
        const e = nested as Record<string, unknown>;
        const code = typeof e.code === 'string' ? e.code : '';
        const msg = typeof e.message === 'string' ? e.message : '';
        if (code && msg) return `${code}: ${msg}`;
        if (msg) return msg;
      }
      if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
    }
  }
  if (err instanceof Error && err.message.trim()) return err.message;
  return String(err);
}
