import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import { NotesExportService } from './notes-export.service';

describe('NotesExportService (WP-177)', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const noteId = '22222222-2222-2222-2222-222222222222';
  const signedAt = new Date('2026-08-01T10:00:00.000Z');

  const signedNote = {
    id: noteId,
    tenantId,
    visitId: '33333333-3333-3333-3333-333333333333',
    encounterId: '44444444-4444-4444-4444-444444444444',
    scribeSessionId: null,
    caseId: null,
    parentNoteId: null,
    noteKind: 'CONSULTATION',
    status: ConsultationNoteStatus.SIGNED,
    signedAt,
    signedById: '55555555-5555-5555-5555-555555555555',
    signerLicenceId: 'DHA-P-1234567',
    contentHash: Buffer.from('hash'),
    createdBy: 'tester',
    updatedBy: 'tester',
    createdAt: signedAt,
    updatedAt: signedAt,
    deletedAt: null,
    sections: [
      {
        id: 'sec-1',
        tenantId,
        noteId,
        section: 'CHIEF_COMPLAINT',
        bodyEnc: Buffer.from('Headache'),
        structured: { text: 'Headache' },
        authoredById: '55555555-5555-5555-5555-555555555555',
        aiAssisted: false,
        createdBy: 'tester',
        updatedBy: 'tester',
        createdAt: signedAt,
        updatedAt: signedAt,
        deletedAt: null,
      },
    ],
    addenda: [],
    serviceOrders: [
      {
        id: 'order-1',
        tenantId,
        visitId: '33333333-3333-3333-3333-333333333333',
        encounterId: '44444444-4444-4444-4444-444444444444',
        noteId,
        code: '99213',
        description: 'Office visit',
        orderedById: '55555555-5555-5555-5555-555555555555',
        orderedAt: signedAt,
        authRequirement: 'NotRequired',
        authorizationNumber: 'AUTH-001',
        releaseState: 'Released',
        releaseBlockCode: null,
        releaseBlockReason: null,
        releaseEvaluatedAt: null,
        patientNotifiedAt: null,
        patientDecision: null,
        isTimeBased: true,
        startedAt: signedAt,
        endedAt: new Date('2026-08-01T10:30:00.000Z'),
        measuredMinutes: 30,
        units: 1,
        performedAt: signedAt,
        createdBy: 'tester',
        updatedBy: 'tester',
        createdAt: signedAt,
        updatedAt: signedAt,
        deletedAt: null,
      },
    ],
    signedBy: {
      id: '55555555-5555-5555-5555-555555555555',
      cognitoSub: 'clinician-a',
      displayName: 'Dr Test',
    },
  };

  function setup(findResult: unknown) {
    const prisma = {
      consultationNote: {
        findFirst: jest.fn().mockResolvedValue(findResult),
      },
    };
    return { service: new NotesExportService(prisma as never), prisma };
  }

  it('exports a signed note as JSON with Document Room stub id', async () => {
    const { service } = setup(signedNote);
    const result = await service.export(noteId, tenantId, 'auditor-a', 'json');
    expect(result.contentType).toBe('application/json');
    expect(result.body).toMatchObject({
      noteId,
      status: ConsultationNoteStatus.SIGNED,
      signature: expect.objectContaining({
        signerLicenceId: 'DHA-P-1234567',
        signedAt: signedAt.toISOString(),
      }),
      orders: [
        expect.objectContaining({
          authorizationNumber: 'AUTH-001',
          measuredSpan: expect.objectContaining({ measuredMinutes: 30 }),
        }),
      ],
    });
    expect(typeof result.body.renderedDocumentId).toBe('string');
    expect(result.body.documentRoom).toMatchObject({ stub: true });
  });

  it('exports a signed note as FHIR Composition', async () => {
    const { service } = setup(signedNote);
    const result = await service.export(noteId, tenantId, 'auditor-a', 'fhir');
    expect(result.contentType).toBe('application/fhir+json');
    expect(result.body).toMatchObject({
      resourceType: 'Composition',
      status: 'final',
      id: noteId,
    });
  });

  it('rejects draft notes', async () => {
    const { service } = setup({
      ...signedNote,
      status: ConsultationNoteStatus.DRAFT,
      signedAt: null,
    });
    await expect(service.export(noteId, tenantId, 'auditor-a', 'json')).rejects.toMatchObject({
      response: { error: { code: 'DOMAIN_RULE_VIOLATION' } },
    });
  });

  it('404 for cross-tenant / missing note', async () => {
    const { service } = setup(null);
    await expect(service.export(noteId, tenantId, 'auditor-a', 'json')).rejects.toMatchObject({
      response: { error: { code: 'NOT_FOUND' } },
    });
  });
});
