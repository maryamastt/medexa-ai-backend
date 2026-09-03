import { Prisma } from '@prisma/client';
import { decryptPhi } from '../../../infrastructure/database/phi-crypto';
import {
  ConsultationNoteSectionKey,
  PRIOR_NOTE_SUMMARY_SECTIONS,
} from '../consultation-note.constants';

export type PriorNoteSummary = {
  complaint: string | null;
  assessment: string | null;
  examination: string | null;
  orders: string | null;
};

export type PriorNoteSectionView = {
  section: string;
  text: string;
  structured: Record<string, unknown>;
  aiAssisted: boolean;
};

export type PriorSignedNoteView = {
  noteId: string;
  visitId: string;
  encounterId: string;
  department: string;
  signedAt: string;
  signedById: string | null;
  noteKind: string;
  summary: PriorNoteSummary;
  sections?: PriorNoteSectionView[];
};

export function sectionText(
  section: {
    section: string;
    bodyEnc: Uint8Array;
    structured: Prisma.JsonValue;
  },
): { text: string; structured: Record<string, unknown> } {
  const structured =
    section.structured !== null &&
    typeof section.structured === 'object' &&
    !Array.isArray(section.structured)
      ? (section.structured as Record<string, unknown>)
      : {};

  const fromStructured = extractTextFromStructured(structured);
  if (fromStructured) {
    return { text: fromStructured, structured };
  }

  const decrypted = decryptPhi(Buffer.from(section.bodyEnc));
  if (!decrypted?.trim()) {
    return { text: '', structured };
  }

  try {
    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    const text = extractTextFromStructured(parsed) ?? decrypted;
    return { text, structured: parsed };
  } catch {
    return { text: decrypted, structured };
  }
}

export function buildPriorNoteSummary(
  sections: Array<{
    section: string;
    bodyEnc: Uint8Array;
    structured: Prisma.JsonValue;
  }>,
  serviceOrderDescriptions: string[],
): PriorNoteSummary {
  const bySection = new Map<string, string>();
  for (const row of sections) {
    bySection.set(row.section, sectionText(row).text);
  }

  const mdmStructured =
    sections.find((s) => s.section === ConsultationNoteSectionKey.MDM)
      ?.structured ?? {};
  const mdm =
    mdmStructured !== null &&
    typeof mdmStructured === 'object' &&
    !Array.isArray(mdmStructured)
      ? (mdmStructured as Record<string, unknown>)
      : {};

  const assessment =
    pickString(mdm, ['assessment', 'findings', 'clinicalImpression']) ??
    bySection.get(ConsultationNoteSectionKey.MDM) ??
    null;

  const ordersFromMdm =
    pickString(mdm, ['orders', 'plan', 'treatmentPlan']) ?? null;
  const ordersFromServiceLines =
    serviceOrderDescriptions.length > 0
      ? serviceOrderDescriptions.join('; ')
      : null;

  return {
    complaint:
      bySection.get(ConsultationNoteSectionKey.CHIEF_COMPLAINT) ?? null,
    examination:
      bySection.get(ConsultationNoteSectionKey.PHYSICAL_EXAMINATION) ?? null,
    assessment: assessment || null,
    orders: ordersFromMdm ?? ordersFromServiceLines,
  };
}

export function buildPriorNoteView(input: {
  note: {
    id: string;
    visitId: string;
    encounterId: string;
    noteKind: string;
    signedAt: Date | null;
    signedById: string | null;
  };
  visit: { department: string };
  sections: Array<{
    section: string;
    bodyEnc: Uint8Array;
    structured: Prisma.JsonValue;
    aiAssisted: boolean;
  }>;
  serviceOrders: Array<{ description: string }>;
  summaryOnly: boolean;
}): PriorSignedNoteView {
  const summary = buildPriorNoteSummary(input.sections, input.serviceOrders.map((o) => o.description));

  const view: PriorSignedNoteView = {
    noteId: input.note.id,
    visitId: input.note.visitId,
    encounterId: input.note.encounterId,
    department: input.visit.department,
    signedAt: input.note.signedAt?.toISOString() ?? '',
    signedById: input.note.signedById,
    noteKind: input.note.noteKind,
    summary,
  };

  if (!input.summaryOnly) {
    view.sections = input.sections.map((section) => {
      const parsed = sectionText(section);
      return {
        section: section.section,
        text: parsed.text,
        structured: parsed.structured,
        aiAssisted: section.aiAssisted,
      };
    });
  } else {
    view.sections = input.sections
      .filter((s) =>
        (PRIOR_NOTE_SUMMARY_SECTIONS as readonly string[]).includes(s.section),
      )
      .map((section) => {
        const parsed = sectionText(section);
        return {
          section: section.section,
          text: parsed.text,
          structured: parsed.structured,
          aiAssisted: section.aiAssisted,
        };
      });
  }

  return view;
}

function extractTextFromStructured(structured: Record<string, unknown>): string | null {
  const preferredKeys = [
    'text',
    'body',
    'content',
    'narrative',
    'chiefComplaint',
    'historyOfIllness',
    'physicalExam',
    'assessment',
    'plan',
  ];
  for (const key of preferredKeys) {
    const value = structured[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  const stringValues = Object.values(structured).filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
  if (stringValues.length > 0) {
    return stringValues.join(' ').trim();
  }
  return null;
}

function pickString(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}
