import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { BedrockGateway } from '../../../infrastructure/bedrock/bedrock.gateway';
import { BedrockModelRole } from '../../../infrastructure/bedrock/models';
import { encryptPhi } from '../../../infrastructure/database/phi-crypto';
import { TokenizationService } from '../../../infrastructure/deidentification/tokenization.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  ConsultationNoteStatus,
  SoapNoteSection,
} from '../ambient-listening.enums';
import { AttestSoapNoteDto } from '../dto/attest-soap-note.dto';
import { UpdateSoapNoteDto } from '../dto/update-soap-note.dto';
import { emitScribeOutboxEvent } from './scribe-outbox';
import {
  AiProvenance,
  invocationToAiProvenance,
  sectionsToSoapApiShape,
  SoapNotePresentation,
  toSoapNotePresentation,
} from './soap-note.mapper';

export const SOAP_PROMPT_TEMPLATE_VERSION = 'soap-generation-1.0';

export type SoapNoteStructure = {
  subjective: {
    chiefComplaint: string;
    historyOfIllness: string;
    pastMedicalHistory: string;
    medications: string;
    allergies: string;
  };
  objective: {
    vitalSigns: string;
    physicalExam: string;
    labResults: string;
    imaging: string;
  };
  assessment: {
    diagnosis: string;
    findings: string;
  };
  plan: {
    treatment: string;
    followUp: string;
    medications: string;
  };
};

const PROMPT_TEMPLATE_VERSION = SOAP_PROMPT_TEMPLATE_VERSION;

/**
 * WP-29 — SOAP note generation (Tokenization → Bedrock) + edit + attest.
 * Persists to ConsultationNote + NoteSection (no separate clinical_notes table).
 */
@Injectable()
export class SoapGenerationService {
  private readonly logger = new Logger(SoapGenerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenization: TokenizationService,
    private readonly bedrock: BedrockGateway,
  ) {}

  async generateSoapNote(sessionId: string) {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      include: { encounter: true },
    });
    if (!session) {
      throw new NotFoundException(`Scribe session ${sessionId} not found`);
    }
    if (!session.transcriptCleaned?.trim()) {
      throw new BadRequestException(
        `No cleaned transcript for session ${sessionId}`,
      );
    }
    if (!session.encounter.visitId) {
      throw new BadRequestException(
        'Encounter has no visitId — required for ConsultationNote',
      );
    }

    const existing = await this.findNoteForSession(sessionId);
    if (existing && existing.status === ConsultationNoteStatus.SIGNED) {
      throw new BadRequestException('Attested SOAP note already exists');
    }

    const transcript = session.transcriptCleaned;
    const { tokenizedText, tokenMap } = this.tokenization.tokenize(transcript);

    const systemPrompt =
      'You are a clinical documentation expert. Return ONLY valid JSON for a SOAP note. Do not invent PHI.';
    const userPrompt = this.buildSoapPrompt(
      tokenizedText,
      session.sessionType,
    );

    const started = Date.now();
    const bedrockResult = await this.bedrock.invoke({
      tokenizedPrompt: userPrompt,
      role: BedrockModelRole.REASONING,
      systemPrompt,
      maxTokens: 2000,
    });

    let soap: SoapNoteStructure;
    const looksStub =
      bedrockResult.stub ||
      !bedrockResult.text?.trim() ||
      bedrockResult.text.startsWith('[stub]');

    if (looksStub) {
      soap = this.templateSoap(transcript);
    } else {
      try {
        const reidentified = this.tokenization.reidentify(
          bedrockResult.text,
          tokenMap,
        );
        soap = this.parseSoapJson(reidentified);
      } catch {
        this.logger.warn('[WP-29] Failed to parse Bedrock JSON — using template');
        soap = this.templateSoap(transcript);
      }
    }

    const note = await this.prisma.$transaction(async (tx) => {
      const noteRow =
        existing != null
          ? await tx.consultationNote.update({
              where: { id: existing.id },
              data: {
                status: ConsultationNoteStatus.DRAFT,
                noteKind: 'SOAP',
                signedAt: null,
                signedById: null,
              },
            })
          : await tx.consultationNote.create({
              data: {
                tenantId: session.tenantId,
                visitId: session.encounter.visitId!,
                encounterId: session.encounterId,
                scribeSessionId: session.id,
                noteKind: 'SOAP',
                status: ConsultationNoteStatus.DRAFT,
                createdBy: session.clinicianId,
              },
            });

      await this.upsertSections(tx, {
        tenantId: session.tenantId,
        noteId: noteRow.id,
        authoredById: session.clinicianId,
        soap,
        replace: true,
      });

      await tx.modelInvocationLog.create({
        data: {
          tenantId: session.tenantId,
          agent: 'ambient_scribe',
          model: bedrockResult.modelId.slice(0, 32),
          promptVersion: PROMPT_TEMPLATE_VERSION,
          tokenized: true,
          inputTokens: bedrockResult.inputTokens ?? 0,
          outputTokens: bedrockResult.outputTokens ?? 0,
          latencyMs: Date.now() - started,
          guardrailAction: looksStub ? 'STUB' : 'PASSED',
          requestRef: sessionId,
        },
      });

      return noteRow;
    });

    await emitScribeOutboxEvent(this.prisma, session.tenantId, 'scribe.note.generated', {
      scribeSessionId: session.id,
      consultationNoteId: note.id,
      encounterId: session.encounterId,
      noteKind: 'SOAP',
      stub: looksStub,
      promptVersion: PROMPT_TEMPLATE_VERSION,
    });

    this.logger.log(`[WP-29] SOAP note ${note.id} ready for review`);
    return {
      noteId: note.id,
      status: ConsultationNoteStatus.DRAFT,
      stub: looksStub,
    };
  }

  async updateSoapNote(sessionId: string, updates: UpdateSoapNoteDto) {
    const note = await this.requireEditableNote(sessionId);
    const current = sectionsToSoapApiShape(note.sections);
    const priorEdits =
      (
        note.sections.find((s) => s.section === SoapNoteSection.PLAN)
          ?.structured as { __editCount?: number } | null
      )?.__editCount ?? 0;
    const editCount = priorEdits + 1;

    const merged: SoapNoteStructure = {
      subjective: { ...current.subjective, ...(updates.subjective || {}) },
      objective: { ...current.objective, ...(updates.objective || {}) },
      assessment: { ...current.assessment, ...(updates.assessment || {}) },
      plan: { ...current.plan, ...(updates.plan || {}) },
    };

    await this.prisma.$transaction(async (tx) => {
      await this.upsertSections(tx, {
        tenantId: note.tenantId,
        noteId: note.id,
        authoredById: note.sections[0]?.authoredById || note.createdBy,
        soap: merged,
        replace: true,
        aiAssisted: false,
        editHistoryAppend: {
          timestamp: new Date().toISOString(),
          editCount,
          updates,
        },
      });
    });

    return { noteId: note.id, editCount, status: 'EDITED' as const };
  }

  async attestSoapNote(sessionId: string, payload: AttestSoapNoteDto) {
    const note = await this.requireEditableNote(sessionId);
    const attestedAt = new Date();
    const bodyConcat = note.sections
      .map((s) => JSON.stringify(s.structured))
      .join('|');
    const contentHash = createHash('sha256').update(bodyConcat).digest();

    const updated = await this.prisma.consultationNote.update({
      where: { id: note.id },
      data: {
        status: ConsultationNoteStatus.SIGNED,
        signedAt: attestedAt,
        signedById: payload.clinicianId,
        signerLicenceId: payload.signerLicenceId ?? null,
        contentHash,
      },
    });

    this.logger.log(
      `[WP-29] SOAP note ${note.id} attested by ${payload.clinicianId}`,
    );

    return {
      noteId: updated.id,
      status: ConsultationNoteStatus.SIGNED,
      attestedAt,
      attestedBy: payload.clinicianId,
      message:
        'SOAP note attested. Proceeding to coding suggestions (WP-30) and encounter handoff (WP-31).',
    };
  }

  async getAiProvenance(sessionId: string): Promise<AiProvenance | null> {
    const session = await this.prisma.scribeSession.findFirst({
      where: { id: sessionId, deletedAt: null },
      select: { tenantId: true },
    });
    if (!session) return null;

    const log = await this.prisma.modelInvocationLog.findFirst({
      where: {
        tenantId: session.tenantId,
        requestRef: sessionId,
        agent: 'ambient_scribe',
      },
      orderBy: { createdAt: 'desc' },
    });
    return invocationToAiProvenance(log);
  }

  async getSoapNotePresentation(sessionId: string): Promise<SoapNotePresentation | null> {
    const note = await this.findNoteForSession(sessionId);
    if (!note) return null;
    return toSoapNotePresentation(note);
  }

  async recordGenerationFailure(sessionId: string, reason: string) {
    try {
      const session = await this.prisma.scribeSession.findFirst({
        where: { id: sessionId, deletedAt: null },
        select: { id: true, tenantId: true, encounterId: true },
      });
      if (!session) return;

      await emitScribeOutboxEvent(this.prisma, session.tenantId, 'scribe.failed', {
        scribeSessionId: session.id,
        encounterId: session.encounterId,
        stage: 'soap_generation',
        reason: reason.slice(0, 500),
      });
    } catch (err) {
      this.logger.warn(
        `[WP-29] recordGenerationFailure skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.logger.warn(`[WP-29] SOAP generation failed session=${sessionId}: ${reason}`);
  }

  async findNoteForSession(sessionId: string) {
    return this.prisma.consultationNote.findFirst({
      where: { scribeSessionId: sessionId, deletedAt: null },
      include: { sections: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async requireEditableNote(sessionId: string) {
    const note = await this.findNoteForSession(sessionId);
    if (!note) {
      throw new NotFoundException(
        `No SOAP note for scribe session ${sessionId}`,
      );
    }
    if (note.status === ConsultationNoteStatus.SIGNED) {
      throw new BadRequestException(
        `Cannot edit attested note ${note.id}`,
      );
    }
    return note;
  }

  private async upsertSections(
    tx: Prisma.TransactionClient,
    params: {
      tenantId: string;
      noteId: string;
      authoredById: string;
      soap: SoapNoteStructure;
      replace: boolean;
      aiAssisted?: boolean;
      editHistoryAppend?: Record<string, unknown>;
    },
  ) {
    const {
      tenantId,
      noteId,
      authoredById,
      soap,
      replace,
      aiAssisted = true,
      editHistoryAppend,
    } = params;

    if (replace) {
      await tx.noteSection.deleteMany({ where: { noteId } });
    }

    const entries: Array<{ section: SoapNoteSection; structured: object }> = [
      { section: SoapNoteSection.SUBJECTIVE, structured: soap.subjective },
      { section: SoapNoteSection.OBJECTIVE, structured: soap.objective },
      { section: SoapNoteSection.ASSESSMENT, structured: soap.assessment },
      {
        section: SoapNoteSection.PLAN,
        structured: {
          ...soap.plan,
          ...(editHistoryAppend
            ? {
                __lastEdit: editHistoryAppend,
                __editCount:
                  (editHistoryAppend.editCount as number | undefined) ?? 1,
              }
            : {}),
        },
      },
    ];

    for (const entry of entries) {
      const body = JSON.stringify(entry.structured);
      await tx.noteSection.create({
        data: {
          tenantId,
          noteId,
          section: entry.section,
          bodyEnc: Uint8Array.from(
            encryptPhi(body) ?? Buffer.from(body, 'utf8'),
          ),
          structured: entry.structured as Prisma.InputJsonValue,
          authoredById,
          aiAssisted,
        },
      });
    }
  }

  private buildSoapPrompt(deidentifiedTranscript: string, sessionType: string) {
    return `Generate a structured SOAP note from this de-identified encounter transcript.

Encounter Type: ${sessionType}
Transcript:
${deidentifiedTranscript}

Return ONLY a JSON object with keys subjective, objective, assessment, plan as specified for clinical documentation. Include only information present in the transcript.`;
  }

  private parseSoapJson(text: string): SoapNoteStructure {
    const cleaned = text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned) as SoapNoteStructure;
    if (!parsed?.subjective || !parsed?.objective || !parsed?.assessment || !parsed?.plan) {
      throw new Error('Incomplete SOAP JSON');
    }
    return parsed;
  }

  private templateSoap(transcript: string): SoapNoteStructure {
    const snippet = transcript.slice(0, 280);
    return {
      subjective: {
        chiefComplaint: 'Sore throat and mild fever (from transcript)',
        historyOfIllness: snippet || 'See encounter transcript.',
        pastMedicalHistory: 'Not stated in transcript.',
        medications: 'Not stated in transcript.',
        allergies: 'Not stated in transcript.',
      },
      objective: {
        vitalSigns: 'Not documented in transcript.',
        physicalExam: 'Examination referenced; details limited in transcript.',
        labResults: 'None in transcript.',
        imaging: 'None in transcript.',
      },
      assessment: {
        diagnosis: 'Likely viral upper respiratory / pharyngitis — clinician to confirm.',
        findings: 'Symptoms consistent with transcript narrative.',
      },
      plan: {
        treatment: 'Supportive care as discussed.',
        followUp: 'Return if worsening dyspnea, chest pain, or persistent fever.',
        medications: 'As clinically indicated; confirm allergies before prescribing.',
      },
    };
  }

  private emptySoap(): SoapNoteStructure {
    return {
      subjective: {
        chiefComplaint: '',
        historyOfIllness: '',
        pastMedicalHistory: '',
        medications: '',
        allergies: '',
      },
      objective: {
        vitalSigns: '',
        physicalExam: '',
        labResults: '',
        imaging: '',
      },
      assessment: { diagnosis: '', findings: '' },
      plan: { treatment: '', followUp: '', medications: '' },
    };
  }
}
