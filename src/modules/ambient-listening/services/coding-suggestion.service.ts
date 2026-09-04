import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { uuidFromSeed } from '../../../common/tenancy/tenant-context';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { BedrockModelRole } from '../../../infrastructure/bedrock/models';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  TerminologyMappingService,
  type TerminologyType,
} from '../../../fhir/services/terminology-mapping.service';
import { ConsultationNoteStatus } from '../ambient-listening.enums';
import { computeClaimsReadinessScore } from './coding-readiness';
import {
  BedrockCodingDraft,
  CodingSuggestionsPayload,
  CodingSuggestionsView,
  DiagnosisSuggestion,
  ServiceLineSuggestion,
} from './coding-suggestion.types';
import { sectionsToSoapApiShape } from './soap-note.mapper';
import { SoapGenerationService } from './soap-generation.service';

export const CODING_PROMPT_TEMPLATE_VERSION = 'coding-suggestion-1.0';
const AGENT_NAME = 'ambient_coding';

/**
 * WP-30 — ICD/CPT/DDC suggestions from reviewed SOAP note.
 * Reuses BedrockGateway, TokenizationService, TerminologyMappingService (WP-27).
 * Draft suggestions live in agent_decision.inputsRef — never auto-posted to diagnosis/service_line.
 */
@Injectable()
export class CodingSuggestionService {
  private readonly logger = new Logger(CodingSuggestionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenization: TokenizationService,
    private readonly bedrock: BedrockGateway,
    private readonly terminology: TerminologyMappingService,
    private readonly soap: SoapGenerationService,
  ) {}

  async generateCodingSuggestions(sessionId: string) {
    const session = await this.loadSessionContext(sessionId);
    const soapNote = await this.soap.findNoteForSession(sessionId);
    if (!soapNote) {
      throw new BadRequestException(
        `SOAP note required before coding suggestions (session ${sessionId})`,
      );
    }

    const soapText = this.serializeSoapForPrompt(soapNote.sections);
    const { tokenizedText, tokenMap } = this.tokenization.tokenize(soapText);

    const systemPrompt =
      'You are a medical coding assistant. Return ONLY valid JSON. Suggest ICD-10-CM diagnoses and CPT/DDC service lines with confidence (0-1) and rationale. Never invent PHI.';
    const userPrompt = this.buildCodingPrompt(tokenizedText, session.sessionType);

    const started = Date.now();
    const bedrockResult = await this.bedrock.invoke({
      tokenizedPrompt: userPrompt,
      role: BedrockModelRole.REASONING,
      systemPrompt,
      maxTokens: 1800,
    });

    const looksStub =
      bedrockResult.stub ||
      !bedrockResult.text?.trim() ||
      bedrockResult.text.startsWith('[stub]');

    let draft: BedrockCodingDraft;
    if (looksStub) {
      draft = this.templateCodingDraft(soapText);
    } else {
      try {
        const reidentified = this.tokenization.reidentify(
          bedrockResult.text,
          tokenMap,
        );
        draft = this.parseCodingJson(reidentified);
      } catch {
        this.logger.warn('[WP-30] Failed to parse Bedrock coding JSON — template');
        draft = this.templateCodingDraft(soapText);
      }
    }

    const diagnoses = await this.validateDiagnoses(
      draft.diagnoses ?? [],
      session.tenantId,
    );
    const serviceLines = await this.validateServiceLines(
      draft.serviceLines ?? [],
      session.tenantId,
    );
    const soapAttested = soapNote.status === ConsultationNoteStatus.SIGNED;
    const claimsReadinessScore = computeClaimsReadinessScore({
      diagnoses,
      serviceLines,
      soapAttested,
    });

    const payload: CodingSuggestionsPayload = {
      scribeSessionId: sessionId,
      encounterId: session.encounterId,
      diagnoses,
      serviceLines,
      claimsReadinessScore,
      advisory: true,
      stub: looksStub,
      promptVersion: CODING_PROMPT_TEMPLATE_VERSION,
      generatedAt: new Date().toISOString(),
    };

    const decisionId = uuidFromSeed(`ambient-coding:${sessionId}`);
    let modelInvocationId: string | null = null;

    await this.prisma.$transaction(async (tx) => {
      const invocation = await tx.modelInvocationLog.create({
        data: {
          tenantId: session.tenantId,
          agent: AGENT_NAME,
          model: bedrockResult.modelId.slice(0, 32),
          promptVersion: CODING_PROMPT_TEMPLATE_VERSION,
          tokenized: true,
          inputTokens: bedrockResult.inputTokens ?? 0,
          outputTokens: bedrockResult.outputTokens ?? 0,
          latencyMs: Date.now() - started,
          guardrailAction: looksStub ? 'STUB' : 'PASSED',
          requestRef: `${sessionId}:coding`,
        },
      });
      modelInvocationId = invocation.id;

      await tx.agentDecision.upsert({
        where: { id: decisionId },
        create: {
          id: decisionId,
          tenantId: session.tenantId,
          visitId: session.visitId,
          agent: AGENT_NAME,
          decision: 'SUGGESTED',
          explanation:
            'AI coding suggestions — clinician must confirm via encounter diagnoses/service-lines APIs (WP-24). Rules engine governs claim eligibility; model does not override rules.',
          readinessScore: claimsReadinessScore,
          modelInvocationId: invocation.id,
          inputsRef: payload as unknown as Prisma.InputJsonValue,
        },
        update: {
          decision: 'SUGGESTED',
          explanation:
            'AI coding suggestions — clinician must confirm via encounter diagnoses/service-lines APIs (WP-24). Rules engine governs claim eligibility; model does not override rules.',
          readinessScore: claimsReadinessScore,
          modelInvocationId: invocation.id,
          inputsRef: payload as unknown as Prisma.InputJsonValue,
        },
      });
    });

    this.logger.log(
      `[WP-30] Coding suggestions ready session=${sessionId} readiness=${claimsReadinessScore} stub=${looksStub}`,
    );

    return {
      ...payload,
      agentDecisionId: decisionId,
      modelInvocationId,
    };
  }

  async getCodingSuggestions(sessionId: string): Promise<CodingSuggestionsView | null> {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      select: { tenantId: true },
    });
    if (!session) return null;

    const decisionId = uuidFromSeed(`ambient-coding:${sessionId}`);
    const decision = await this.prisma.agentDecision.findFirst({
      where: { id: decisionId, tenantId: session.tenantId, agent: AGENT_NAME },
      include: { modelInvocation: true },
    });
    if (!decision?.inputsRef) return null;

    const payload = decision.inputsRef as unknown as CodingSuggestionsPayload;
    const log = decision.modelInvocation;

    return {
      ...payload,
      claimsReadinessScore:
        decision.readinessScore ?? payload.claimsReadinessScore ?? 0,
      aiProvenance: log
        ? {
            model: log.model,
            promptVersion: log.promptVersion,
            tokenized: log.tokenized,
            guardrailAction: log.guardrailAction,
            latencyMs: log.latencyMs,
            inputTokens: log.inputTokens,
            outputTokens: log.outputTokens,
            stub: log.guardrailAction === 'STUB',
          }
        : null,
    };
  }

  async recordGenerationFailure(sessionId: string, reason: string) {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      include: { encounter: { select: { visitId: true } } },
    });
    if (!session) return;

    const decisionId = uuidFromSeed(`ambient-coding:${sessionId}`);
    await this.prisma.agentDecision.upsert({
      where: { id: decisionId },
      create: {
        id: decisionId,
        tenantId: session.tenantId,
        visitId: session.encounter.visitId,
        agent: AGENT_NAME,
        decision: 'FAILED',
        explanation: reason.slice(0, 500),
        readinessScore: 0,
        inputsRef: {
          scribeSessionId: sessionId,
          encounterId: session.encounterId,
          failed: true,
          reason: reason.slice(0, 500),
        },
      },
      update: {
        decision: 'FAILED',
        explanation: reason.slice(0, 500),
        readinessScore: 0,
      },
    });

    this.logger.warn(`[WP-30] Coding suggestion failed session=${sessionId}: ${reason}`);
  }

  private async loadSessionContext(sessionId: string) {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      include: { encounter: { select: { visitId: true } } },
    });
    if (!session) {
      throw new NotFoundException(`Scribe session ${sessionId} not found`);
    }
    if (!session.encounter.visitId) {
      throw new BadRequestException('Encounter visitId required for coding suggestions');
    }
    return {
      tenantId: session.tenantId,
      encounterId: session.encounterId,
      visitId: session.encounter.visitId,
      sessionType: session.sessionType,
    };
  }

  private serializeSoapForPrompt(
    sections: Array<{ section: string; structured: Prisma.JsonValue }>,
  ): string {
    const soap = sectionsToSoapApiShape(sections);
    return JSON.stringify(soap, null, 2);
  }

  private buildCodingPrompt(deidentifiedSoap: string, sessionType: string) {
    return `From this de-identified SOAP note, suggest billing codes.

Encounter type: ${sessionType}
SOAP JSON:
${deidentifiedSoap}

Return ONLY JSON:
{
  "diagnoses": [{ "code": "ICD10", "codingSystem": "ICD10CM", "type": "PRINCIPAL|SECONDARY", "confidence": 0.0-1.0, "rationale": "..." }],
  "serviceLines": [{ "code": "...", "codingSystem": "CPT|DDC", "quantity": 1, "confidence": 0.0-1.0, "rationale": "..." }]
}
Include only codes supported by the note.`;
  }

  private parseCodingJson(text: string): BedrockCodingDraft {
    const cleaned = text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    return JSON.parse(cleaned) as BedrockCodingDraft;
  }

  private templateCodingDraft(soapText: string): BedrockCodingDraft {
    const lower = soapText.toLowerCase();
    const pharyngitis = lower.includes('throat') || lower.includes('pharyng');
    return {
      diagnoses: [
        {
          code: pharyngitis ? 'J02.9' : 'R50.9',
          codingSystem: 'ICD10CM',
          type: 'PRINCIPAL',
          confidence: 0.78,
          rationale: pharyngitis
            ? 'Template: sore throat narrative in SOAP note.'
            : 'Template: fever narrative in SOAP note — clinician to confirm.',
        },
      ],
      serviceLines: [
        {
          code: '99213',
          codingSystem: 'CPT',
          quantity: 1,
          confidence: 0.72,
          rationale: 'Template: established patient outpatient visit level — confirm MDM/time.',
        },
      ],
    };
  }

  private async validateDiagnoses(
    raw: BedrockCodingDraft['diagnoses'],
    tenantId: string,
  ): Promise<DiagnosisSuggestion[]> {
    const items = raw ?? [];
    const results: DiagnosisSuggestion[] = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const code = (item.code ?? '').trim().toUpperCase();
      if (!code) continue;
      const resolution = await this.terminology.resolve('ICD10CM', code, {
        tenantId,
      });
      const type =
        item.type?.toUpperCase() === 'SECONDARY' ? 'SECONDARY' : 'PRINCIPAL';
      results.push({
        code,
        codingSystem: 'ICD10CM',
        description:
          resolution.mapped === true
            ? resolution.display
            : 'Code not found in dictionary — clinician review required',
        type,
        confidence: this.clampConfidence(item.confidence),
        rationale:
          item.rationale?.trim() ||
          'Suggested from SOAP note content — confirm before claim.',
        dictionaryValidated: resolution.mapped === true,
      });
    }
    return results;
  }

  private async validateServiceLines(
    raw: BedrockCodingDraft['serviceLines'],
    tenantId: string,
  ): Promise<ServiceLineSuggestion[]> {
    const items = raw ?? [];
    const results: ServiceLineSuggestion[] = [];
    for (const item of items) {
      const code = (item.code ?? '').trim().toUpperCase();
      if (!code) continue;
      const codingSystem =
        item.codingSystem?.toUpperCase() === 'DDC' ? 'DDC' : 'CPT';
      const termType: TerminologyType = codingSystem === 'DDC' ? 'DDC' : 'CPT';
      const resolution = await this.terminology.resolve(termType, code, {
        tenantId,
      });
      results.push({
        code,
        codingSystem,
        description:
          resolution.mapped === true
            ? resolution.display
            : 'Code not found in dictionary — clinician review required',
        quantity: Math.max(1, Number(item.quantity ?? 1) || 1),
        confidence: this.clampConfidence(item.confidence),
        rationale:
          item.rationale?.trim() ||
          'Suggested from SOAP note content — confirm before claim.',
        dictionaryValidated: resolution.mapped === true,
      });
    }
    return results;
  }

  private clampConfidence(value: number | undefined): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0.75;
    return Math.max(0, Math.min(1, n));
  }
}
