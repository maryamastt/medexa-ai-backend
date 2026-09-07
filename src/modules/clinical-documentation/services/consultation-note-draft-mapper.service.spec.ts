import { SoapNoteSection } from '../../ambient-listening/ambient-listening.enums';
import { LegalNoteSection } from '../consultation-note.constants';
import { ConsultationNoteDraftMapperService } from './consultation-note-draft-mapper.service';

describe('ConsultationNoteDraftMapperService', () => {
  const mapper = new ConsultationNoteDraftMapperService();

  it('maps supported SOAP fields and never fabricates MDM', () => {
    const seeds = mapper.mapFromSoapSections([
      {
        section: SoapNoteSection.SUBJECTIVE,
        structured: {
          chiefComplaint: 'Sore throat',
          historyOfIllness: 'Started 3 days ago',
          pastMedicalHistory: 'Asthma',
          medications: 'Salbutamol',
          allergies: 'NKDA',
        },
      },
      {
        section: SoapNoteSection.OBJECTIVE,
        structured: {
          physicalExam: 'Pharyngeal erythema',
        },
      },
      {
        section: SoapNoteSection.ASSESSMENT,
        structured: {
          diagnosis: 'Pharyngitis',
          findings: 'Inflamed oropharynx',
        },
      },
    ]);

    expect(seeds.map((row) => row.section)).toEqual([
      LegalNoteSection.ChiefComplaint,
      LegalNoteSection.HPI,
      LegalNoteSection.Histories,
      LegalNoteSection.PhysicalExamination,
    ]);
    expect(seeds.every((row) => row.aiAssisted)).toBe(true);
    expect(seeds.some((row) => row.section === LegalNoteSection.MDM)).toBe(false);
  });

  it('skips placeholder SOAP values', () => {
    const seeds = mapper.mapFromSoapSections([
      {
        section: SoapNoteSection.SUBJECTIVE,
        structured: {
          chiefComplaint: 'Not stated in transcript.',
          historyOfIllness: 'Not documented',
        },
      },
    ]);
    expect(seeds).toHaveLength(0);
  });
});
