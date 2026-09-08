import { Injectable } from '@nestjs/common';
import {
  LEGAL_NOTE_SECTIONS,
  LegalNoteSection,
} from '../consultation-note.constants';

export type ConsultationNoteCompleteness = {
  noteId: string;
  complete: boolean;
  presentSections: LegalNoteSection[];
  missingSections: LegalNoteSection[];
  presentCount: number;
  totalRequired: number;
};

type SectionRow = {
  section: string;
  narrative: string;
};

@Injectable()
export class ConsultationNoteCompletenessService {
  evaluate(noteId: string, sections: SectionRow[]): ConsultationNoteCompleteness {
    const presentSections = LEGAL_NOTE_SECTIONS.filter((key) =>
      sections.some((row) => row.section === key && row.narrative.trim().length > 0),
    );
    const missingSections = LEGAL_NOTE_SECTIONS.filter(
      (key) => !presentSections.includes(key),
    );
    const presentCount = presentSections.length;
    const totalRequired = LEGAL_NOTE_SECTIONS.length;
    return {
      noteId,
      complete: presentCount === totalRequired,
      presentSections,
      missingSections,
      presentCount,
      totalRequired,
    };
  }

  assertComplete(noteId: string, sections: SectionRow[]): ConsultationNoteCompleteness {
    const result = this.evaluate(noteId, sections);
    if (!result.complete) {
      throw new Error(
        `Consultation note ${noteId} incomplete: missing ${result.missingSections.join(', ')}`,
      );
    }
    return result;
  }
}
