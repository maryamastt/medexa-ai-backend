import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { BaseAgent } from '../../agents/services/base-agent';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { BedrockModelRole } from '../../../infrastructure/bedrock/models';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { DbClient } from '../../../infrastructure/prisma/prisma.service';
import {
  AppealAuthor,
  AppealStatus,
  DenialFamily,
} from '../denials.enums';
import { categoryForCode, patientNameFromCase } from '../denials.helpers';
import { DenialsService } from '../denials.service';
import { SubmitAppealDto } from '../dto/submit-appeal.dto';

const denialAgentInclude = {
  case: { include: { patient: true } },
  payer: true,
  appeals: { orderBy: { createdAt: 'asc' as const } },
  evidenceItems: true,
} satisfies Prisma.DenialCaseInclude;

type DenialForAgent = Prisma.DenialCaseGetPayload<{
  include: typeof denialAgentInclude;
}>;

type AppealRow = DenialForAgent['appeals'][number];

/**
 * Group J — Denial Appeal & Recovery Agent.
 * Denial appeal agent; drafting uses Nest Tokenization → Bedrock.
 */
@Injectable()
export class AppealsAgent extends BaseAgent {
  readonly agentKey = 'denials_appeals';

  private denial!: DenialForAgent;
  private appeal!: AppealRow;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenization: TokenizationService,
    private readonly bedrock: BedrockGateway,
    private readonly denialsService: DenialsService,
  ) {
    super();
  }

  /** Tenant-scoped client — required so reads see rows written in the request transaction. */
  private get db(): DbClient {
    return this.prisma.db;
  }

  /** BaseAgent entry — expects `{ denialCaseId: string }`. */
  async run(input: Record<string, unknown>) {
    const denialCaseId = String(input.denialCaseId || '');
    if (!denialCaseId) {
      return { agentKey: this.agentKey, error: 'denialCaseId required' };
    }
    const appeal = await this.runPipeline(denialCaseId);
    return {
      agentKey: this.agentKey,
      denialCaseId,
      appealId: appeal.id,
      status: appeal.status,
      appealDraft: appeal.appealDraft,
    };
  }

  async load(denialCaseId: string) {
    const denial = await this.db.denialCase.findFirst({
      where: { id: denialCaseId, deletedAt: null },
      include: denialAgentInclude,
    });
    if (!denial) {
      throw new NotFoundException(`DenialCase ${denialCaseId} not found`);
    }
    this.denial = denial;

    let appeal = denial.appeals[0];
    if (!appeal) {
      appeal = await this.db.appeal.create({
        data: {
          tenantId: denial.tenantId,
          denialCaseId: denial.id,
          status: AppealStatus.DRAFT,
          draftedBy: AppealAuthor.AGENT,
          evidence: [],
        },
      });
    }
    this.appeal = appeal;
    return this;
  }

  /** WP-87 */
  async categorizeDenial() {
    const code = this.denial.denialCodeId || '';
    const rootCause = categoryForCode(code);
    this.denial = await this.db.denialCase.update({
      where: { id: this.denial.id },
      data: { rootCause },
      include: denialAgentInclude,
    });
  }

  /** WP-88 — stub evidence items. */
  async assembleEvidence() {
    if (this.denial.evidenceItems.length === 0) {
      await this.db.evidenceItem.createMany({
        data: [
          {
            tenantId: this.denial.tenantId,
            denialCaseId: this.denial.id,
            evidenceType: 'CLINICAL',
            sourceType: 'ENCOUNTER',
            citation: 'Patient encounter note 2026-08',
            relevanceScore: new Prisma.Decimal('90.00'),
            extractedAt: new Date(),
          },
          {
            tenantId: this.denial.tenantId,
            denialCaseId: this.denial.id,
            evidenceType: 'REGULATORY',
            sourceType: 'RULE',
            citation: 'DHA Rule ECL-AUTH-042',
            relevanceScore: new Prisma.Decimal('85.00'),
            extractedAt: new Date(),
          },
        ],
      });
    }

    this.appeal = await this.db.appeal.update({
      where: { id: this.appeal.id },
      data: {
        evidence: [{ type: 'CLINICAL' }, { type: 'REGULATORY' }],
      },
    });

    this.denial = await this.db.denialCase.findUniqueOrThrow({
      where: { id: this.denial.id },
      include: denialAgentInclude,
    });
  }

  /**
   * WP-89 — Appeal letter drafting via TokenizationService → BedrockGateway.
   * Falls back to template letter when Bedrock returns stub/empty.
   */
  async draftAppeal() {
    const patientLabel = patientNameFromCase(this.denial.case) || 'the member';
    const evidenceTexts = this.denial.evidenceItems.map(
      (item) =>
        `[${item.evidenceType} from ${item.sourceType}]: ${item.citation || ''}`,
    );
    const rawContext = [
      `Patient: ${patientLabel}`,
      `Denial Code: ${this.denial.denialCodeId}`,
      `Evidence: ${evidenceTexts.join('; ')}`,
    ].join('\n');

    const { tokenizedText, tokenMap } = this.tokenization.tokenize(rawContext);

    const systemPrompt =
      'You are the Medexa Denial Appeal & Recovery Agent drafting formal UAE healthcare insurance appeals. Cite regulatory rule codes where relevant. Do not invent PHI.';

    const userPrompt = [
      'Draft a formal, professional healthcare payer appeal letter for UAE RCM.',
      `Payer: ${this.denial.payer?.name || 'the Insurance Provider'}.`,
      `Claim: ${this.denial.claimId}.`,
      `Denial code: ${this.denial.denialCodeId}.`,
      'Context (tokenized / de-identified):',
      tokenizedText,
      'Return ONLY a valid JSON object with the following fields: "intro" (string), "closing" (string), "rebuttals" (array of objects with "point", "evidence", "onFile" boolean), "missingEvidence" (array of strings), "citation" (string). Do not wrap in markdown blocks.',
    ].join('\n');

    const bedrockResult = await this.bedrock.invoke({
      tokenizedPrompt: userPrompt,
      role: BedrockModelRole.REASONING,
      systemPrompt,
      maxTokens: 500,
    });

    let letter = (bedrockResult.text || '').trim();
    if (letter.startsWith('```json')) {
      letter = letter.replace(/^```json/, '').replace(/```$/, '').trim();
    }
    
    let draftJson: any;
    const looksStub = bedrockResult.stub || !letter || letter.startsWith('[stub]');

    if (looksStub) {
      draftJson = {
        intro: this.templateAppealLetter(tokenizedText, tokenMap),
        rebuttals: [],
        missingEvidence: [],
        closing: 'Please reconsider based on the evidence provided.',
        citation: ''
      };
    } else {
      try {
        letter = this.tokenization.reidentify(letter, tokenMap);
        draftJson = JSON.parse(letter);
      } catch (e) {
        draftJson = {
          intro: letter,
          rebuttals: [],
          missingEvidence: [],
          closing: '',
          citation: ''
        };
      }
    }

    this.appeal = await this.db.appeal.update({
      where: { id: this.appeal.id },
      data: { appealDraft: draftJson },
    });

    await this.db.denialCase.update({
      where: { id: this.denial.id },
      data: { appealDraft: JSON.stringify(draftJson) },
    });

    return JSON.stringify(draftJson);
  }

  /** WP-90 */
  async scoreAndTriage() {
    const regulatoryWindow = 30;
    const deadline =
      this.denial.deadlineAt ||
      new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const daysRemaining = Math.max(
      0,
      Math.ceil((deadline.getTime() - Date.now()) / (24 * 60 * 60 * 1000)),
    );

    let urgency = 100 * (1 - daysRemaining / regulatoryWindow);
    urgency = Math.min(100, Math.max(0, urgency));

    const evidenceCount = this.denial.evidenceItems.length;
    let winnability = (evidenceCount / 5.0) * 100 * 0.8;
    winnability = Math.min(100, Math.max(0, winnability));

    const amount = parseFloat(String(this.denial.amountAed));
    const valueNormalized = Math.min(100, amount / 100);
    const priorityRank =
      urgency * 0.5 + winnability * 0.3 + valueNormalized * 0.2;

    this.appeal = await this.db.appeal.update({
      where: { id: this.appeal.id },
      data: {
        urgencyScore: new Prisma.Decimal(urgency.toFixed(2)),
        winnabilityScore: new Prisma.Decimal(winnability.toFixed(2)),
        priorityScore: new Prisma.Decimal(priorityRank.toFixed(2)),
      },
    });

    this.denial = await this.db.denialCase.update({
      where: { id: this.denial.id },
      data: { winnability: new Prisma.Decimal(winnability.toFixed(2)) },
      include: denialAgentInclude,
    });
  }

  /** WP-96 */
  async routeAppeal() {
    let assignmentReason = 'Standard Routing';
    let status = 'ASSIGNED';
    const amount = parseFloat(String(this.denial.amountAed));

    if (amount > 50000 || this.denial.fwaFlag) {
      assignmentReason = 'Escalated: High Value or FWA';
      status = 'ESCALATED';
    } else if (this.denial.rootCause === DenialFamily.AUTH) {
      assignmentReason = 'Routed to Auth Specialist';
    } else if (this.denial.rootCause === DenialFamily.CODE) {
      assignmentReason = 'Routed to Coding Specialist';
    } else {
      assignmentReason = 'Routed to General Reviewer';
    }

    await this.db.appealAssignment.create({
      data: {
        tenantId: this.denial.tenantId,
        denialCaseId: this.denial.id,
        assignedReviewerId: randomUUID(),
        assignmentReason,
        status,
      },
    });
  }

  /** WP-93 — FWA / HICAL stubs */
  async handleFwa() {
    if (!this.denial.fwaFlag) return;

    const recovery = await this.db.recoveryCase.create({
      data: {
        tenantId: this.denial.tenantId,
        caseId: this.denial.caseId,
        reason: 'FWA',
        amountAed: this.denial.amountAed,
        fwaFlag: true,
        hicalRequired: true,
      },
    });

    const mockHicalRef = `HICAL-DHIC-${new Date()
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, '')}-${randomUUID().slice(0, 8)}`;

    await this.db.hicalReport.create({
      data: {
        tenantId: this.denial.tenantId,
        recoveryCaseId: recovery.id,
        denialCaseId: this.denial.id,
        reportRef: mockHicalRef,
        submittedTo: 'DHIC',
        lawReference: 'DHIC FWA Mandate',
        filedAt: new Date(),
        status: 'FILED',
      },
    });

    this.denial = await this.db.denialCase.update({
      where: { id: this.denial.id },
      data: {
        hicalReference: mockHicalRef,
        hicalFiledAt: new Date(),
      },
      include: denialAgentInclude,
    });

    const terminal = new Set([
      AppealStatus.WON,
      AppealStatus.LOST,
      AppealStatus.CLOSED,
    ]);
    if (!terminal.has(this.denial.status as AppealStatus)) {
      await this.denialsService.transitionState({
        denialCaseId: this.denial.id,
        newStatus: AppealStatus.ESCALATED,
        reason: 'FWA flagged, HICAL reported, escalated to Compliance.',
      });
      await this.refresh();
    }
  }

  /** WP-91 / WP-92 — Submit appeal for a specific denial case */
  async submitAppealForCase(denialCaseId: string, input?: SubmitAppealDto) {
    await this.load(denialCaseId);
    return this.submitAppeal(input);
  }

  /**
   * WP-91 / WP-92 — Official eClaimLink XML dispatch via DHPO/EDCH adapter with Resubmission.Type.
   */
  async submitAppeal(input?: SubmitAppealDto): Promise<{
    transactionReference: string;
    eclaimPayloadId: string;
    resubmissionType: string;
    status: string;
    message: string;
  }> {
    if (!this.denial) {
      throw new NotFoundException('No denial case loaded in AppealsAgent.');
    }

    const res = await this.denialsService.submitAppeal(
      this.denial.id,
      input,
      'AppealsAgent',
      this.denial.tenantId,
    );

    await this.refresh();

    return {
      transactionReference: res.transactionReference,
      eclaimPayloadId: res.eclaimPayloadId,
      resubmissionType: res.resubmissionType,
      status: res.status,
      message: res.message,
    };
  }

  /**
   * Automated pipeline WP-87..90, WP-93, WP-96.
   * Submission (WP-91) stays after human review.
   */
  async runPipeline(denialCaseId: string) {
    await this.load(denialCaseId);
    await this.categorizeDenial();
    await this.assembleEvidence();
    await this.draftAppeal();
    await this.scoreAndTriage();
    await this.routeAppeal();
    await this.handleFwa();
    await this.refresh();
    return this.appeal;
  }

  private async refresh() {
    this.denial = await this.db.denialCase.findUniqueOrThrow({
      where: { id: this.denial.id },
      include: denialAgentInclude,
    });
    this.appeal = this.denial.appeals[0] || this.appeal;
  }

  private templateAppealLetter(
    tokenizedContext: string,
    tokenMap: Record<string, string>,
  ): string {
    const patientToken =
      Object.keys(tokenMap).find((k) => k.includes('PATIENT')) || patientNameFromCase(this.denial.case) || 'the member';
    const payerName = this.denial.payer?.name || 'the Insurance Provider';
    const draft = `
To Whom It May Concern at ${payerName},

We are writing to formally appeal the denial of claim ${this.denial.claimId} for ${patientToken}.
The claim was denied for reason code ${this.denial.denialCodeId}.

Based on our records, we are submitting the following evidence to support this appeal:
${tokenizedContext}

Please process this appeal within the regulatory deadline.

Sincerely,
Medexa Revenue Recovery Team
`.trim();
    return this.tokenization.reidentify(draft, tokenMap);
  }
}
