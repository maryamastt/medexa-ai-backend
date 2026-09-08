import { ConsultationNoteContentHashService, type CanonicalNoteContentInput, type CanonicalServiceOrderSlice } from './consultation-note-content-hash.service';
import { LegalNoteSection } from '../consultation-note.constants';

describe('ConsultationNoteContentHashService (WP-171)', () => {
  const service = new ConsultationNoteContentHashService();

  const baseInput = (): CanonicalNoteContentInput => ({
    noteId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    visitId: '33333333-3333-4333-8333-333333333333',
    encounterId: '44444444-4444-4444-8444-444444444444',
    noteKind: 'CONSULTATION',
    sectionNarratives: {
      [LegalNoteSection.ChiefComplaint]: 'Headache',
      [LegalNoteSection.HPI]: 'Three days',
      [LegalNoteSection.Histories]: 'No PMH',
      [LegalNoteSection.PhysicalExamination]: 'Normal exam',
      [LegalNoteSection.MDM]: 'Low complexity',
    },
    serviceOrders: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        code: '99213',
        startedAt: '2026-09-01T10:00:00.000Z',
        endedAt: '2026-09-01T10:30:00.000Z',
        measuredMinutes: 30,
        units: 2,
      },
    ],
  });

  it('produces the same hash for identical legal content', () => {
    const first = service.hashNoteContent(baseInput());
    const second = service.hashNoteContent(baseInput());
    expect(first.equals(second)).toBe(true);
  });

  it('changes hash when a legal section narrative changes', () => {
    const first = service.hashNoteContent(baseInput());
    const changed = baseInput();
    changed.sectionNarratives[LegalNoteSection.MDM] = 'Moderate complexity';
    const second = service.hashNoteContent(changed);
    expect(first.equals(second)).toBe(false);
  });

  it('orders service slices deterministically regardless of input order', () => {
    const input = baseInput();
    const unordered: CanonicalServiceOrderSlice[] = [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        code: '99214',
        startedAt: null,
        endedAt: null,
        measuredMinutes: null,
        units: 1,
      },
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        code: '99213',
        startedAt: null,
        endedAt: null,
        measuredMinutes: null,
        units: 1,
      },
    ] satisfies CanonicalServiceOrderSlice[];
    input.serviceOrders = unordered;
    const reversed = {
      ...input,
      serviceOrders: [...unordered].reverse(),
    };
    expect(service.hashNoteContent(input).equals(service.hashNoteContent(reversed))).toBe(true);
  });
});
