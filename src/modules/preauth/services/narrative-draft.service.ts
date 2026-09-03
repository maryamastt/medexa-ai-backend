import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ModelGateway } from '../../agents/services/model-gateway';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  canDraftNecessityNarrative,
  formatNecessityNarrative,
  parseNecessityNarrativeJson,
  type NarrativePurpose,
  type NecessityNarrativeSections,
} from '../domain/narrative-gate';
import {
  evaluateGrounding,
  type EvidenceSource,
} from '../domain/grounding-gate';
import { ClinicalContextTool } from './clinical-context.tool';
import { ClinicalFactsService } from './clinical-facts.service';
import { NarrativeCriticService } from './narrative-critic.service';
import { NarrativeSemanticCache } from './narrative-semantic-cache.service';
import { PlaybookRetrievalService } from './playbook-retrieval.service';
import { sanitizeEvidenceBundle } from '../domain/prompt-sanitizer';
import {
  ACTIVE_NECESSITY_PROMPT_KEY,
  getPromptDefinition,
  promptAttribution,
} from '../constants/prompt-registry';
import { PreauthMetricsService } from './preauth-metrics.service';

const PROMPT_VERSION = ACTIVE_NECESSITY_PROMPT_KEY;

/**
 * Phase 3 — MN narrative draft with semantic cache + Haiku critic reflection.
 * Tokenize → (cache hit?) → Bedrock Sonnet → critic → validate → persist.
 * Never sets requirement / payerDecision.
 */
@Injectable()
export class NarrativeDraftService {
  constructor(
    private readonly clinicalFacts: ClinicalFactsService,
    private readonly retrieval: PlaybookRetrievalService,
    private readonly models: ModelGateway,
    private readonly clinicalContext: ClinicalContextTool,
    private readonly critic: NarrativeCriticService,
    private readonly semanticCache: NarrativeSemanticCache,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly metrics?: PreauthMetricsService,
  ) {}

  async draft(input: {
    tenantId: string;
    serviceOrderId: string;
    actor?: string;
    skipCache?: boolean;
  }) {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    const actor = input.actor ?? 'system';
    const auth = await this.prisma.db.authorizationRequest.findFirst({
      where: {
        serviceOrderId: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
      include: {
        documentRequirements: { where: { deletedAt: null } },
        ruleLayerResults: { where: { deletedAt: null } },
      },
    });
    if (!auth) {
      throw new NotFoundException('Run assess before drafting narrative');
    }

    const missingDocCount = auth.documentRequirements.filter(
      (d) => d.state !== 'Provided',
    ).length;
    const gate = canDraftNecessityNarrative({
      decisionCode: inferDecisionCode(auth),
      reviewStatus: auth.reviewStatus,
      submissionStatus: auth.submissionStatus,
      missingDocCount,
      needsEscalation: auth.reviewStatus === 'Escalated',
      alreadyHasNarrative: Boolean(auth.necessityNarrative?.trim()),
    });
    if (!gate.allowed) {
      throw new UnprocessableEntityException(gate.reason);
    }

    const ctx = await this.clinicalFacts.loadOrderContext(
      input.tenantId,
      input.serviceOrderId,
    );

    // Agentic tool: enrich prompt with structured evidence (read-only)
    const contextHits = await this.clinicalContext.query({
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
    });

    const chunks = await this.retrieval.retrieve({
      tenantId: input.tenantId,
      payerName: ctx.payerName,
      payerCode: ctx.payerCode,
      serviceCode: ctx.procedureCode,
    });

    const payer = ctx.payerName ?? ctx.payerCode ?? 'unknown';
    const clinicalFlags = summarizeClinical(ctx.facts.clinical);
    const factKeys = Object.keys(ctx.facts).filter((k) => k !== 'clinical');
    const layerReasons = auth.ruleLayerResults.map(
      (r) => `${r.layer}: ${r.reason}`,
    );

    /*
      The exact evidence set the model is shown, labelled, so the grounding gate
      checks the narrative against what was actually supplied rather than against
      a re-derived approximation. Building it here — one list, used both to
      construct the prompt inputs and to judge the output — is what makes the
      gate's verdict reproducible: the same order and the same ruleset produce
      the same sources, so a stored verdict can be re-checked later.
    */
    const evidenceSources: EvidenceSource[] = sanitizeEvidenceBundle([
      { id: 'order:procedure', text: `${ctx.procedureCode} ${ctx.description}` },
      { id: 'order:diagnoses', text: ctx.diagnosisCodes.join(' ') },
      { id: 'order:clinicalFlags', text: `${clinicalFlags} ${factKeys.join(' ')}` },
      { id: 'tool:clinicalContext', text: contextHits.summary },
      ...auth.ruleLayerResults.map((r, i) => ({
        id: `layer[${i}]:${r.layer}`,
        text: `${r.layer} ${r.reason}`,
      })),
      ...chunks.map((c, i) => ({ id: `retrieval[${i}]:${c.source}`, text: c.text })),
    ])
      .filter((s) => s.text.trim().length > 0)
      .map((s) => ({ id: s.id, text: s.text }));

    const redactionCount = sanitizeEvidenceBundle(
      chunks.map((c, i) => ({ id: `retrieval[${i}]`, text: c.text })),
    ).filter((s) => s.redactions.length > 0).length;
    if (redactionCount > 0) {
      this.metrics?.record({
        name: 'preauth_narrative_injection_redaction',
        tenantId: input.tenantId,
        dimensions: { count: redactionCount },
        value: redactionCount,
      });
    }
    const allowedCodes = [ctx.procedureCode, ...ctx.diagnosisCodes].filter(Boolean);

    const cacheKeyInput = {
      tenantId: input.tenantId,
      procedureCode: ctx.procedureCode,
      payer,
      diagnosisCodes: ctx.diagnosisCodes,
      clinicalFlagsJson: clinicalFlags,
      factKeys,
      promptVersion: PROMPT_VERSION,
    };
    const embedText = [
      ctx.procedureCode,
      payer,
      ...ctx.diagnosisCodes,
      clinicalFlags,
      ...factKeys,
      contextHits.summary,
    ].join(' ');

    if (!input.skipCache) {
      const cached = await this.semanticCache.getExactNarrative(cacheKeyInput);
      /*
        A cache hit is re-gated rather than trusted. The cache key covers the
        procedure, payer, diagnoses, clinical flags and prompt version — but not
        the retrieval chunks or the rule layer reasons, which move when a playbook
        or a ruleset is updated. So a narrative that was grounded when stored can
        become ungrounded against today's evidence, and serving it would let a
        stale citation survive the very control that would have caught it on a
        fresh draft. When it fails, execution falls through to a fresh draft
        rather than erroring: the evidence moved, which is a reason to re-draft,
        not a reason to refuse.
      */
      const cachedGrounded =
        cached != null &&
        evaluateGrounding({
          sections: cached.sections,
          sources: evidenceSources,
          allowedCodes,
        }).grounded;
      if (cached && cachedGrounded) {
        const updated = await this.prisma.db.authorizationRequest.update({
          where: { id: auth.id },
          data: {
            necessityNarrative: cached.narrative,
            updatedBy: actor,
          },
        });
        return {
          authorizationRequestId: updated.id,
          necessityNarrative: cached.narrative,
          sections: cached.sections,
          model: {
            modelId: 'semantic-cache',
            stub: false,
            promptVersion: PROMPT_VERSION,
          },
          retrievalChunkCount: chunks.length,
          cacheHit: true,
          clinicalContextFound: contextHits.found,
          critic: { pass: true, reasons: ['cache_reuse'] },
          gate,
        };
      }
    }

    let sections: NecessityNarrativeSections | null = null;
    let modelId = 'unknown';
    let stub = false;
    let criticPass = false;
    let criticReasons: string[] = [];
    let grounding: ReturnType<typeof evaluateGrounding> | null = null;
    const started = Date.now();

    let modelResult;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const promptData = buildPrompt({
        procedureCode: ctx.procedureCode,
        description: ctx.description,
        payer,
        diagnosisCodes: ctx.diagnosisCodes,
        layerReasons,
        retrieval: chunks.map((c) => `[${c.source}] ${c.text}`),
        factKeys,
        clinicalFlags,
        clinicalContextSummary: contextHits.summary,
        purpose: gate.purpose,
        revisionHint:
          attempt > 0
            ? `Previous draft failed auditor: ${criticReasons.join('; ')}. Fix only those gaps.`
            : undefined,
      });

      try {
        modelResult = await this.models.reason(promptData.user, false);
      } catch (err) {
        return {
          authorizationRequestId: auth.id,
          narrativeUnavailable: true,
          reason: `Model unavailable: ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      modelId = modelResult.modelId;
      stub = modelResult.stub;
      const parsed = parseNecessityNarrativeJson(modelResult.text);
      if (!parsed.ok) {
        if ('abstain' in parsed && parsed.abstain) {
          return {
            authorizationRequestId: auth.id,
            narrativeUnavailable: true,
            reason: 'Model abstained from drafting narrative due to lack of information',
          };
        }
        if (attempt === 1) {
          return {
            authorizationRequestId: auth.id,
            narrativeUnavailable: true,
            reason: `Model narrative invalid: ${'error' in parsed ? parsed.error : 'Unknown'}`,
          };
        }
        continue;
      }

      const critiqueInput = {
        tenantId: ctx.tenantId,
        procedureCode: ctx.procedureCode,
        diagnosisCodes: ctx.diagnosisCodes,
        layerReasons,
        clinicalFlags,
        sections: parsed.sections,
      };
      const verdict = await this.critic.critique(critiqueInput);
      criticPass = verdict.pass;
      criticReasons = verdict.reasons;
      if (!verdict.pass) continue;

      /*
        The deterministic gate runs *after* the critic and overrides it. The
        critic is a model judging a model, so it can be talked out of an
        objection by fluent prose; this cannot. Ordering it last also means a
        revision attempt gets the grounding failure as its hint, which is the
        one kind of feedback a model can reliably act on — "you cited something
        that is not in the evidence" names a specific removable sentence.
      */
      grounding = evaluateGrounding({
        sections: parsed.sections,
        sources: evidenceSources,
        allowedCodes,
      });
      if (grounding.grounded) {
        sections = parsed.sections;
        break;
      }
      criticReasons = [...verdict.reasons, `GROUNDING: ${grounding.reason}`];
    }

    if (grounding && !grounding.grounded) {
      /*
        Refused, not trimmed. Reported with spans so a reviewer can see the
        offending text rather than being told the draft was unusable.
      */
      return {
        authorizationRequestId: auth.id,
        narrativeUnavailable: true,
        reason: `GROUNDING_GATE_FAILED: ${grounding.reason}`,
        grounding: {
          citationCoverage: grounding.citationCoverage,
          violations: grounding.violations,
        },
      };
    }

    if (!sections) {
      return {
        authorizationRequestId: auth.id,
        narrativeUnavailable: true,
        reason: 'NARRATIVE_CRITIC_FAILED: ' + criticReasons.join('; '),
      };
    }

    const narrative = formatNecessityNarrative(sections);
    await this.semanticCache.putExactNarrative(cacheKeyInput, sections, narrative);

    const promptMeta = promptAttribution(PROMPT_VERSION);
    const promptDef = getPromptDefinition(PROMPT_VERSION);

    const updated = await this.prisma.db.authorizationRequest.update({
      where: { id: auth.id },
      data: {
        necessityNarrative: narrative,
        updatedBy: actor,
      },
    });

    try {
      await this.prisma.db.modelInvocationLog.create({
        data: {
          tenantId: input.tenantId,
          agent: 'preauth',
          model: modelId,
          promptVersion: PROMPT_VERSION,
          latencyMs: Date.now() - started,
          tokenized: true,
          requestRef: auth.id,
        },
      });
    } catch {
      /* audit optional in local stub */
    }

    this.metrics?.record({
      name: 'preauth_narrative_draft_total',
      tenantId: input.tenantId,
      dimensions: {
        cacheHit: false,
        promptHash: promptMeta.promptHash,
      },
    });

    return {
      authorizationRequestId: updated.id,
      necessityNarrative: narrative,
      sections,
      model: {
        modelId,
        stub,
        promptVersion: PROMPT_VERSION,
        promptHash: promptMeta.promptHash,
        promptTemplateHash: promptDef.hash,
      },
      retrievalChunkCount: chunks.length,
      cacheHit: false,
      clinicalContextFound: contextHits.found,
      critic: { pass: criticPass, reasons: criticReasons },
      grounding: grounding
        ? {
            grounded: grounding.grounded,
            citationCoverage: grounding.citationCoverage,
            resolved: grounding.resolved,
          }
        : null,
      gate,
    };
  }
}

function inferDecisionCode(auth: {
  requirement: string;
  reviewStatus: string;
  submissionStatus: string;
}): string {
  if (auth.reviewStatus === 'Escalated') return 'CONFLICTING_INFORMATION';
  if (auth.requirement === 'NotRequired') return 'NOT_REQUIRED';
  if (auth.submissionStatus === 'Ready') return 'READY_FOR_HUMAN_REVIEW';
  return 'BLOCKED_MISSING_INFORMATION';
}

function summarizeClinical(clinical: unknown): string {
  if (!clinical || typeof clinical !== 'object') return '{}';
  const obj = clinical as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'boolean' || typeof v === 'number') safe[k] = v;
  }
  return JSON.stringify(safe);
}

function buildPrompt(input: {
  procedureCode: string;
  description: string;
  payer: string;
  diagnosisCodes: string[];
  layerReasons: string[];
  retrieval: string[];
  factKeys: string[];
  clinicalFlags: string;
  clinicalContextSummary: string;
  purpose: NarrativePurpose;
  revisionHint?: string;
}): { system: string; user: string } {
  /*
    The gate already decided whether this draft can accompany a submission. The
    model needs to know which of the two documents it is writing, or it will
    write a confident payer-facing justification for a case that is blocked —
    fluent text that reads like a conclusion is the failure mode the "rules
    decide, Claude explains" boundary exists to prevent.
  */
  const purposeDirective =
    input.purpose === 'SUBMISSION'
      ? 'This narrative may accompany a payer submission. State the clinical justification supported by the evidence below.'
      : 'This case is NOT clear for submission. Your narrative must explain to a human reviewer what is missing or why it is blocked, using the rule layer reasons below. Do not argue that authorization should be granted.';

  const system = [
    'You are Medexa Pre-Auth narrative assistant.',
    'Write a medical necessity narrative draft for prior authorization.',
    'Do NOT decide if auth is required. Do NOT invent diagnoses or documents.',
    purposeDirective,
    'Every clinical claim must be traceable to the evidence supplied in the user message. If it is not there, do not assert it.',
    'If you do not have enough information to draft the narrative, output exactly {"abstain": true}.',
    'Otherwise, return ONLY JSON that strictly matches the following schema:',
    '{',
    '  "type": "object",',
    '  "properties": {',
    '    "indication": { "type": "string" },',
    '    "priorTreatment": { "type": "string" },',
    '    "clinicalJustification": { "type": "string" },',
    '    "supportingEvidence": { "type": "array", "items": { "type": "string" } }',
    '  },',
    '  "required": ["indication", "priorTreatment", "clinicalJustification", "supportingEvidence"]',
    '}',
  ].join('\n');

  const user = [
    `Narrative purpose: ${input.purpose}`,
    `Procedure: ${input.procedureCode} — ${input.description}`,
    `Payer: ${input.payer}`,
    `Diagnoses: ${input.diagnosisCodes.join(', ') || 'none'}`,
    `Rule layer reasons: ${input.layerReasons.join(' | ') || 'none'}`,
    `Clinical flags (de-identified): ${input.clinicalFlags}`,
    `Fact keys present: ${input.factKeys.join(', ')}`,
    `Structured evidence tool hits: ${input.clinicalContextSummary}`,
    'Retrieved policy context:',
    ...input.retrieval.map((r) => `- ${r}`),
    input.revisionHint ? `Revision: ${input.revisionHint}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return { system, user };
}
