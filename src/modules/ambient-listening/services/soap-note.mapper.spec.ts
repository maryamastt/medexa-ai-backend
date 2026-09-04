import { SoapNoteSection } from '../ambient-listening.enums';
import {
  sectionsToSoapApiShape,
  toSoapNotePresentation,
} from './soap-note.mapper';

describe('soap-note.mapper (WP-29)', () => {
  it('maps note sections to API SOAP shape', () => {
    const shape = sectionsToSoapApiShape([
      {
        section: SoapNoteSection.SUBJECTIVE,
        structured: { chiefComplaint: 'Fever', historyOfIllness: '3 days' },
      },
      {
        section: SoapNoteSection.PLAN,
        structured: {
          treatment: 'Rest',
          __editCount: 2,
          __lastEdit: { timestamp: '2026-01-01' },
        },
      },
    ]);

    expect(shape.subjective.chiefComplaint).toBe('Fever');
    expect(shape.plan.treatment).toBe('Rest');
    expect((shape.plan as Record<string, unknown>).__editCount).toBeUndefined();
  });

  it('builds presentation with attestation flags', () => {
    const presentation = toSoapNotePresentation({
      id: 'note-1',
      status: 'SIGNED',
      noteKind: 'SOAP',
      signedAt: new Date('2026-01-02'),
      signedById: 'clinician-1',
      sections: [
        {
          section: SoapNoteSection.ASSESSMENT,
          structured: { diagnosis: 'Pharyngitis', findings: 'Mild' },
        },
      ],
    });

    expect(presentation.isAttested).toBe(true);
    expect(presentation.assessment.diagnosis).toBe('Pharyngitis');
    expect(presentation.noteKind).toBe('SOAP');
  });
});
