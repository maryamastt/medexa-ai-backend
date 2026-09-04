import { encryptPhi } from '../../../infrastructure/database/phi-crypto';
import { ConsultationNoteSectionKey } from '../consultation-note.constants';
import {
  buildPriorNoteSummary,
  buildPriorNoteView,
  sectionText,
} from './prior-notes.mapper';

describe('prior-notes.mapper (WP-176)', () => {
  it('reads structured section text', () => {
    const result = sectionText({
      section: ConsultationNoteSectionKey.CHIEF_COMPLAINT,
      bodyEnc: new Uint8Array(),
      structured: { chiefComplaint: 'Sore throat for 3 days' },
    });
    expect(result.text).toBe('Sore throat for 3 days');
  });

  it('decrypts bodyEnc when structured is empty', () => {
    const body = encryptPhi(JSON.stringify({ assessment: 'Viral pharyngitis' }));
    const result = sectionText({
      section: ConsultationNoteSectionKey.MDM,
      bodyEnc: Uint8Array.from(body!),
      structured: {},
    });
    expect(result.text).toContain('Viral pharyngitis');
  });

  it('builds SOW summary fields from five-section note', () => {
    const summary = buildPriorNoteSummary(
      [
        {
          section: ConsultationNoteSectionKey.CHIEF_COMPLAINT,
          bodyEnc: new Uint8Array(),
          structured: { chiefComplaint: 'Fever and cough' },
        },
        {
          section: ConsultationNoteSectionKey.PHYSICAL_EXAMINATION,
          bodyEnc: new Uint8Array(),
          structured: { physicalExam: 'Chest clear' },
        },
        {
          section: ConsultationNoteSectionKey.MDM,
          bodyEnc: new Uint8Array(),
          structured: { assessment: 'Upper respiratory infection' },
        },
      ],
      ['Chest X-ray', 'Paracetamol PRN'],
    );

    expect(summary.complaint).toBe('Fever and cough');
    expect(summary.examination).toBe('Chest clear');
    expect(summary.assessment).toBe('Upper respiratory infection');
    expect(summary.orders).toContain('Chest X-ray');
  });

  it('builds prior note view in summary mode', () => {
    const view = buildPriorNoteView({
      note: {
        id: 'note-1',
        visitId: 'visit-1',
        encounterId: 'enc-1',
        noteKind: 'CONSULTATION',
        signedAt: new Date('2026-01-15T10:00:00.000Z'),
        signedById: 'clinician-1',
      },
      visit: { department: 'Internal Medicine' },
      sections: [
        {
          section: ConsultationNoteSectionKey.CHIEF_COMPLAINT,
          bodyEnc: new Uint8Array(),
          structured: { chiefComplaint: 'Headache' },
          aiAssisted: false,
        },
        {
          section: ConsultationNoteSectionKey.HPI,
          bodyEnc: new Uint8Array(),
          structured: { historyOfIllness: '2 days' },
          aiAssisted: true,
        },
      ],
      serviceOrders: [],
      summaryOnly: true,
    });

    expect(view.summary.complaint).toBe('Headache');
    expect(view.sections?.some((s) => s.section === ConsultationNoteSectionKey.HPI)).toBe(
      false,
    );
  });
});
