import { LegalNoteSection } from '../consultation-note.constants';
import { ConsultationNoteCompletenessService } from './consultation-note-completeness.service';

describe('ConsultationNoteCompletenessService', () => {
  const service = new ConsultationNoteCompletenessService();
  const noteId = '11111111-1111-4111-8111-111111111111';

  it('reports 0/5 incomplete when no sections exist', () => {
    const result = service.evaluate(noteId, []);
    expect(result.complete).toBe(false);
    expect(result.presentCount).toBe(0);
    expect(result.totalRequired).toBe(5);
    expect(result.missingSections).toHaveLength(5);
  });

  it('reports partial completeness for 1–4 sections', () => {
    const result = service.evaluate(noteId, [
      { section: LegalNoteSection.ChiefComplaint, narrative: 'Sore throat' },
      { section: LegalNoteSection.HPI, narrative: 'Three days' },
    ]);
    expect(result.presentCount).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.missingSections).toContain(LegalNoteSection.MDM);
  });

  it('reports complete only when all five sections have non-empty narrative', () => {
    const rows = [
      LegalNoteSection.ChiefComplaint,
      LegalNoteSection.HPI,
      LegalNoteSection.Histories,
      LegalNoteSection.PhysicalExamination,
      LegalNoteSection.MDM,
    ].map((section) => ({ section, narrative: `${section} text` }));
    const result = service.evaluate(noteId, rows);
    expect(result.complete).toBe(true);
    expect(result.presentCount).toBe(5);
    expect(result.missingSections).toEqual([]);
  });

  it('treats whitespace-only narrative as missing', () => {
    const result = service.evaluate(noteId, [
      { section: LegalNoteSection.ChiefComplaint, narrative: '   ' },
    ]);
    expect(result.presentCount).toBe(0);
    expect(result.complete).toBe(false);
  });
});
