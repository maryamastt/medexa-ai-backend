import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AuditEventWriter } from '../../../fhir/services/audit-event.writer';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  CONSULTATION_NOTE_KIND,
  ConsultationNoteSectionKey,
  SIGNED_NOTE_STATUS,
} from '../consultation-note.constants';
import { ContinuityOfCareService } from './continuity-of-care.service';

describe('ContinuityOfCareService (WP-176)', () => {
  let service: ContinuityOfCareService;

  const tenantId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  const patientId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const emiratesIdHash = 'hash-eid-784-test';
  const visitId = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

  const prismaMock: Record<string, any> = {
    patient: { findFirst: jest.fn(), findMany: jest.fn() },
    consultationNote: { findMany: jest.fn() },
  };

  const auditMock = { append: jest.fn().mockResolvedValue({ row: {}, fhir: {} }) };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContinuityOfCareService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AuditEventWriter, useValue: auditMock },
      ],
    }).compile();
    service = module.get(ContinuityOfCareService);
  });

  it('returns signed CONSULTATION notes keyed by emirates id hash', async () => {
    prismaMock.patient.findFirst.mockResolvedValue({
      id: patientId,
      emiratesIdHash,
    });
    prismaMock.patient.findMany.mockResolvedValue([{ id: patientId }]);
    prismaMock.consultationNote.findMany.mockResolvedValue([
      {
        id: 'note-signed-1',
        visitId,
        encounterId: 'enc-1',
        noteKind: CONSULTATION_NOTE_KIND,
        status: SIGNED_NOTE_STATUS,
        signedAt: new Date('2026-02-01T09:00:00.000Z'),
        signedById: 'clinician-1',
        visit: { department: 'GP' },
        sections: [
          {
            section: ConsultationNoteSectionKey.CHIEF_COMPLAINT,
            bodyEnc: new Uint8Array(),
            structured: { chiefComplaint: 'Follow-up hypertension' },
            aiAssisted: false,
          },
        ],
        serviceOrders: [{ description: 'Repeat BP check in 2 weeks' }],
      },
    ]);

    const result = await service.listPriorSignedNotes({
      tenantId,
      patientId,
      actor: 'clinician-1',
      query: { summary: true },
    });

    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.summary.complaint).toBe('Follow-up hypertension');
    expect(result.data[0]?.noteKind).toBe('CONSULTATION');
    expect(prismaMock.consultationNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          noteKind: CONSULTATION_NOTE_KIND,
          status: SIGNED_NOTE_STATUS,
        }),
      }),
    );
    expect(auditMock.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'continuity.prior_notes.read',
        actor: 'clinician-1',
      }),
    );
  });

  it('throws when patient not found', async () => {
    prismaMock.patient.findFirst.mockResolvedValue(null);

    await expect(
      service.listPriorSignedNotes({
        tenantId,
        patientId,
        actor: 'clinician-1',
        query: {},
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('passes department and excludeVisitId filters to prisma', async () => {
    prismaMock.patient.findFirst.mockResolvedValue({
      id: patientId,
      emiratesIdHash,
    });
    prismaMock.patient.findMany.mockResolvedValue([{ id: patientId }]);
    prismaMock.consultationNote.findMany.mockResolvedValue([]);

    await service.listPriorSignedNotes({
      tenantId,
      patientId,
      actor: 'clinician-1',
      query: {
        department: 'Cardiology',
        excludeVisitId: visitId,
      },
    });

    expect(prismaMock.consultationNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          visit: expect.objectContaining({
            department: 'Cardiology',
            id: { not: visitId },
          }),
        }),
      }),
    );
  });
});
