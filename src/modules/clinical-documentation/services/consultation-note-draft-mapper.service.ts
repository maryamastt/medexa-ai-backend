import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SoapNoteSection } from '../../ambient-listening/ambient-listening.enums';
import {
  LegalNoteSection,
  SOAP_NOTE_KIND,
} from '../consultation-note.constants';

export type DraftSectionSeed = {
  section: LegalNoteSection;
  narrative: string;
  aiAssisted: true;
  structured: Prisma.InputJsonValue;
};

/**
 * Conservative SOAP → legal consultation note mapping (WP-29 → WP-170).
 * Never fabricates MDM or clinical findings absent from reviewed SOAP content.
 */
@Injectable()
export class ConsultationNoteDraftMapperService {
  mapFromSoapSections(
    soapSections: Array<{ section: string; structured: Prisma.JsonValue }>,
  ): DraftSectionSeed[] {
    const subjective = this.readStructured(soapSections, SoapNoteSection.SUBJECTIVE);
    const objective = this.readStructured(soapSections, SoapNoteSection.OBJECTIVE);
    const seeds: DraftSectionSeed[] = [];

    const chiefComplaint = this.pickText(subjective, 'chiefComplaint');
    if (chiefComplaint) {
      seeds.push(this.seed(LegalNoteSection.ChiefComplaint, chiefComplaint, {
        source: 'soap-subjective',
        field: 'chiefComplaint',
      }));
    }

    const hpi = this.pickText(subjective, 'historyOfIllness');
    if (hpi) {
      seeds.push(this.seed(LegalNoteSection.HPI, hpi, {
        source: 'soap-subjective',
        field: 'historyOfIllness',
      }));
    }

    const histories = this.composeHistories(subjective);
    if (histories) {
      seeds.push(this.seed(LegalNoteSection.Histories, histories, {
        source: 'soap-subjective',
        fields: ['pastMedicalHistory', 'medications', 'allergies'],
      }));
    }

    const physicalExam = this.pickText(objective, 'physicalExam');
    if (physicalExam) {
      seeds.push(this.seed(LegalNoteSection.PhysicalExamination, physicalExam, {
        source: 'soap-objective',
        field: 'physicalExam',
      }));
    }

    // MDM is intentionally omitted — clinician must supply medical decision making.
    return seeds;
  }

  private composeHistories(subjective: Record<string, unknown>): string | null {
    const parts = [
      this.labelled('Past medical history', this.pickText(subjective, 'pastMedicalHistory')),
      this.labelled('Medications', this.pickText(subjective, 'medications')),
      this.labelled('Allergies', this.pickText(subjective, 'allergies')),
    ].filter(Boolean) as string[];
    return parts.length ? parts.join('\n\n') : null;
  }

  private labelled(label: string, value: string | null): string | null {
    if (!value) return null;
    return `${label}:\n${value}`;
  }

  private pickText(structured: Record<string, unknown>, key: string): string | null {
    const raw = structured[key];
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || this.isPlaceholder(trimmed)) return null;
    return trimmed;
  }

  private isPlaceholder(value: string): boolean {
    const lower = value.toLowerCase();
    return (
      lower.startsWith('not stated')
      || lower.startsWith('not documented')
      || lower.startsWith('none in transcript')
    );
  }

  private readStructured(
    sections: Array<{ section: string; structured: Prisma.JsonValue }>,
    key: SoapNoteSection,
  ): Record<string, unknown> {
    const row = sections.find((item) => item.section === key);
    return (row?.structured ?? {}) as Record<string, unknown>;
  }

  private seed(
    section: LegalNoteSection,
    narrative: string,
    structured: Record<string, unknown>,
  ): DraftSectionSeed {
    return {
      section,
      narrative,
      aiAssisted: true,
      structured: { ...structured, noteKind: SOAP_NOTE_KIND },
    };
  }
}
