import { Prisma } from '@prisma/client';
import { SoapNoteSection } from '../ambient-listening.enums';
import { SoapNoteStructure } from './soap-generation.service';

export type SoapNoteApiShape = {
  subjective: SoapNoteStructure['subjective'];
  objective: SoapNoteStructure['objective'];
  assessment: SoapNoteStructure['assessment'];
  plan: SoapNoteStructure['plan'];
};

export type SoapNotePresentation = {
  id: string;
  status: string;
  noteKind: string;
  subjective: SoapNoteApiShape['subjective'];
  objective: SoapNoteApiShape['objective'];
  assessment: SoapNoteApiShape['assessment'];
  plan: SoapNoteApiShape['plan'];
  isAttested: boolean;
  signedAt: Date | null;
  signedById: string | null;
};

export type AiProvenance = {
  model: string;
  promptVersion: string;
  tokenized: boolean;
  guardrailAction: string | null;
  latencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  stub: boolean;
};

export function sectionsToSoapApiShape(
  sections: Array<{ section: string; structured: Prisma.JsonValue }>,
): SoapNoteApiShape {
  const empty = emptySoapApiShape();
  for (const s of sections) {
    const data = (s.structured || {}) as Record<string, unknown>;
    if (s.section === SoapNoteSection.SUBJECTIVE) {
      empty.subjective = { ...empty.subjective, ...(data as SoapNoteApiShape['subjective']) };
    } else if (s.section === SoapNoteSection.OBJECTIVE) {
      empty.objective = { ...empty.objective, ...(data as SoapNoteApiShape['objective']) };
    } else if (s.section === SoapNoteSection.ASSESSMENT) {
      empty.assessment = { ...empty.assessment, ...(data as SoapNoteApiShape['assessment']) };
    } else if (s.section === SoapNoteSection.PLAN) {
      const { __lastEdit: _e, __editCount: _c, ...plan } = data;
      empty.plan = { ...empty.plan, ...(plan as SoapNoteApiShape['plan']) };
    }
  }
  return empty;
}

export function toSoapNotePresentation(note: {
  id: string;
  status: string;
  noteKind: string;
  signedAt: Date | null;
  signedById: string | null;
  sections: Array<{ section: string; structured: Prisma.JsonValue }>;
}): SoapNotePresentation {
  const shape = sectionsToSoapApiShape(note.sections);
  return {
    id: note.id,
    status: note.status,
    noteKind: note.noteKind,
    ...shape,
    isAttested: note.status === 'SIGNED',
    signedAt: note.signedAt,
    signedById: note.signedById,
  };
}

export function invocationToAiProvenance(
  log: {
    model: string;
    promptVersion: string;
    tokenized: boolean;
    guardrailAction: string | null;
    latencyMs: number | null;
    inputTokens: number;
    outputTokens: number;
  } | null,
): AiProvenance | null {
  if (!log) return null;
  return {
    model: log.model,
    promptVersion: log.promptVersion,
    tokenized: log.tokenized,
    guardrailAction: log.guardrailAction,
    latencyMs: log.latencyMs,
    inputTokens: log.inputTokens,
    outputTokens: log.outputTokens,
    stub: log.guardrailAction === 'STUB',
  };
}

function emptySoapApiShape(): SoapNoteApiShape {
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
