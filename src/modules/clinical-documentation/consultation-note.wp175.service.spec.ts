import { BadRequestException } from '@nestjs/common';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import { ADDENDUM_NOTE_KIND, LEGAL_NOTE_KIND } from './consultation-note.constants';
import { ADDENDUM_NOTE_STATUS, ADDENDUM_SECTION } from './documentation-query.constants';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { ConsultationNoteService } from './consultation-note.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const CLINICIAN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

describe('ConsultationNoteService WP-175 addendum immutability', () => {
  const actor = {
    id: CLINICIAN_ID,
    email: 'clinician@test.local',
    firstName: 'Clin',
    lastName: 'Ician',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'CLINICIAN' },
    permissions: ['clinical:write'],
  };

  const crypto = new ConsultationNoteSectionCryptoService();
  let note: Record<string, unknown>;
  let prisma: {
    consultationNote: {
      findFirst: (args: { where: Record<string, unknown> }) => Promise<typeof note | null>;
    };
    noteSection: {
      upsert: jest.Mock;
    };
  };
  let service: ConsultationNoteService;

  beforeEach(() => {
    note = {
      id: NOTE_ID,
      tenantId: TENANT_A,
      noteKind: ADDENDUM_NOTE_KIND,
      status: ADDENDUM_NOTE_STATUS,
      signedAt: null,
      caseId: null,
      deletedAt: null,
    };
    prisma = {
      consultationNote: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id !== NOTE_ID) return null;
          if ('tenantId' in where && where.tenantId !== TENANT_A) return null;
          return { ...note, sections: [] };
        },
      },
      noteSection: {
        upsert: jest.fn(),
      },
    };
    service = new ConsultationNoteService(
      prisma as never,
      crypto,
      {} as never,
      {} as never,
    );
  });

  it('rejects section PATCH on submitted ADDENDUM', async () => {
    await expect(
      service.updateSection(TENANT_A, NOTE_ID, 'CHIEF_COMPLAINT', actor, {
        narrative: 'changed',
      }),
    ).rejects.toThrow('Submitted addendum responses cannot be edited.');
    expect(prisma.noteSection.upsert).not.toHaveBeenCalled();
  });

  it('still rejects signed CONSULTATION edits through editable guard', async () => {
    note.noteKind = LEGAL_NOTE_KIND;
    note.status = ConsultationNoteStatus.SIGNED;
    note.signedAt = new Date();

    await expect(
      service.updateSection(TENANT_A, NOTE_ID, 'CHIEF_COMPLAINT', actor, {
        narrative: 'changed',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.noteSection.upsert).not.toHaveBeenCalled();
  });

  it('documents ADDENDUM clarification section is outside WP-170 legal sections', () => {
    expect(ADDENDUM_SECTION).toBe('Clarification');
  });
});
