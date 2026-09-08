import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { QueryStatus } from '@prisma/client';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import { LEGAL_NOTE_KIND } from './consultation-note.constants';
import {
  ADDENDUM_NOTE_KIND,
  ADDENDUM_SECTION,
  WP175_AUDIT_ACTION,
} from './documentation-query.constants';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { DocumentationQueryBlockerService } from './services/documentation-query-blocker.service';
import { DocumentationQueryService } from './services/documentation-query.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const CASE_ID = '88888888-8888-4888-8888-888888888888';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VISIT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REVIEWER_ID = '11111111-1111-4111-8111-111111111111';
const CLINICIAN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_CLINICIAN_ID = '22222222-2222-4222-8222-222222222222';
const QUERY_ID = '33333333-3333-4333-8333-333333333333';

describe('DocumentationQueryService (WP-175)', () => {
  const reviewer = {
    id: REVIEWER_ID,
    email: 'reviewer@test.local',
    firstName: 'Rev',
    lastName: 'iewer',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'REVIEWER' },
    permissions: ['preauth:approve'],
  };
  const clinician = {
    id: CLINICIAN_ID,
    email: 'clinician@test.local',
    firstName: 'Clin',
    lastName: 'Ician',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'CLINICIAN' },
    permissions: ['clinical:write'],
  };
  const otherClinician = { ...clinician, id: OTHER_CLINICIAN_ID, firstName: 'Other', lastName: 'Clinician' };

  let store: ReturnType<typeof createStore>;
  let service: DocumentationQueryService;
  let blocker: DocumentationQueryBlockerService;

  beforeEach(() => {
    store = createStore();
    blocker = new DocumentationQueryBlockerService();
    service = new DocumentationQueryService(
      store.prisma as never,
      new ConsultationNoteSectionCryptoService(),
      blocker,
    );
  });

  it('raises query only against signed legal note', async () => {
    const result = await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'Please clarify MDM complexity.',
    });
    expect(result.status).toBe(QueryStatus.Open);
    expect(result.reason).toBe('MissingMDM');
    expect(result.blocking).toBe(true);
  });

  it('rejects SOAP/draft note', async () => {
    store.note.status = ConsultationNoteStatus.DRAFT;
    (store.note as { signedAt: Date | null }).signedAt = null;
    await expect(
      service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
        reason: 'MissingMDM',
        question: 'Why?',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires canonical reason', async () => {
    await expect(
      service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
        reason: 'insufficient-documentation' as never,
        question: 'Why?',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects empty question', async () => {
    await expect(
      service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
        reason: 'Other',
        question: '   ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reviewer raises query with server-controlled metadata', async () => {
    const result = await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'DiagnosisMismatch',
      question: 'Dx mismatch',
    });
    expect(result.raisedById).toBe(REVIEWER_ID);
    expect(result.raisedAt).toBeTruthy();
    expect(store.queries[0].raisedById).toBe(REVIEWER_ID);
  });

  it('enforces tenant isolation on raise', async () => {
    await expect(
      service.raiseQuery(TENANT_B, NOTE_ID, reviewer, {
        reason: 'Other',
        question: 'Cross tenant',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not change original signed note when raising query', async () => {
    const hashBefore = store.note.contentHash;
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingLaterality',
      question: 'Laterality?',
    });
    expect(store.note.contentHash).toEqual(hashBefore);
    expect(store.note.status).toBe(ConsultationNoteStatus.SIGNED);
  });

  it('OPEN blocks claim progression', () => {
    const blockers = blocker.assertNoOpenDocumentationQueries([
      { id: QUERY_ID, reason: 'MissingMDM', status: QueryStatus.Open },
    ]);
    expect(blockers[0]).toMatch(/^QUERY_OPEN:/);
  });

  it('clinician responds with new ADDENDUM', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingTimeSpan',
      question: 'Time span?',
    });
    const queryId = store.queries[0].id as string;
    const answered = await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'Total time 32 minutes documented.',
    });
    expect(answered.status).toBe(QueryStatus.Answered);
    expect(store.addenda).toHaveLength(1);
    expect(store.addenda[0].noteKind).toBe(ADDENDUM_NOTE_KIND);
  });

  it('response links correct parent note', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'UnsupportedLevel',
      question: 'Level?',
    });
    const queryId = store.queries[0].id as string;
    const answered = await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'Moderate MDM supported by data reviewed.',
    });
    expect(answered.responseNoteId).toBe(store.addenda[0].id);
    expect(store.addenda[0].parentNoteId).toBe(NOTE_ID);
  });

  it('rejects unauthorized clinician response', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    const queryId = store.queries[0].id as string;
    await expect(
      service.respondToQuery(TENANT_A, queryId, otherClinician, {
        clarification: 'Not my patient',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ANSWERED requires responseNoteId', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    const queryId = store.queries[0].id as string;
    const answered = await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'MDM detail',
    });
    expect(answered.responseNoteId).toBeTruthy();
    expect(answered.respondedAt).toBeTruthy();
  });

  it('ANSWERED remains claim-blocking', () => {
    const blockers = blocker.assertNoOpenDocumentationQueries([
      { id: QUERY_ID, reason: 'MissingMDM', status: QueryStatus.Answered },
    ]);
    expect(blockers[0]).toMatch(/^QUERY_ANSWERED:/);
  });

  it('reviewer closes answered query', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    const queryId = store.queries[0].id as string;
    await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'MDM detail',
    });
    const closed = await service.closeQuery(TENANT_A, queryId, reviewer);
    expect(closed.status).toBe(QueryStatus.Closed);
    expect(closed.closedAt).toBeTruthy();
    expect(closed.blocking).toBe(false);
  });

  it('CLOSED stops blocking', () => {
    const blockers = blocker.assertNoOpenDocumentationQueries([
      { id: QUERY_ID, reason: 'MissingMDM', status: QueryStatus.Closed },
    ]);
    expect(blockers).toHaveLength(0);
  });

  it('cannot close OPEN query', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    const queryId = store.queries[0].id as string;
    await expect(service.closeQuery(TENANT_A, queryId, reviewer)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('cannot respond twice inconsistently', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    const queryId = store.queries[0].id as string;
    await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'First answer',
    });
    await expect(
      service.respondToQuery(TENANT_A, queryId, clinician, {
        clarification: 'Second answer',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('addendum does not create new Case', async () => {
    const casesBefore = store.cases.length;
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    await service.respondToQuery(TENANT_A, store.queries[0].id as string, clinician, {
      clarification: 'Answer',
    });
    expect(store.cases).toHaveLength(casesBefore);
    expect(store.addenda[0].caseId).toBeNull();
  });

  it('addendum does not re-trigger WP-171 billing transition', async () => {
    const billingBefore = store.cases[0].billingStatus;
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    await service.respondToQuery(TENANT_A, store.queries[0].id as string, clinician, {
      clarification: 'Answer',
    });
    expect(store.cases[0].billingStatus).toBe(billingBefore);
  });

  it('writes DOCUMENTATION_QUERY_RAISED audit event', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    expect(store.auditEvents.some((e) => e.action === WP175_AUDIT_ACTION.RAISED)).toBe(true);
  });

  it('writes DOCUMENTATION_QUERY_ANSWERED audit event', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    await service.respondToQuery(TENANT_A, store.queries[0].id as string, clinician, {
      clarification: 'Answer',
    });
    expect(store.auditEvents.some((e) => e.action === WP175_AUDIT_ACTION.ANSWERED)).toBe(true);
  });

  it('writes DOCUMENTATION_QUERY_CLOSED audit event', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    const queryId = store.queries[0].id as string;
    await service.respondToQuery(TENANT_A, queryId, clinician, {
      clarification: 'Answer',
    });
    await service.closeQuery(TENANT_A, queryId, reviewer);
    expect(store.auditEvents.some((e) => e.action === WP175_AUDIT_ACTION.CLOSED)).toBe(true);
  });

  it('original signed contentHash unchanged after respond', async () => {
    const hashBefore = Buffer.from(store.note.contentHash ?? []);
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'Other',
      question: 'Clarify',
    });
    await service.respondToQuery(TENANT_A, store.queries[0].id as string, clinician, {
      clarification: 'Answer',
    });
    expect(Buffer.from(store.note.contentHash ?? [])).toEqual(hashBefore);
  });

  it('creates clinician notification on raise', async () => {
    await service.raiseQuery(TENANT_A, NOTE_ID, reviewer, {
      reason: 'MissingMDM',
      question: 'MDM?',
    });
    expect(store.notifications).toHaveLength(1);
    expect(store.notifications[0].userId).toBe(CLINICIAN_ID);
    expect(store.notifications[0].kind).toBe('documentation-query');
  });

  it('does not reference EventBridge or Step Functions (WP-31 boundary)', () => {
    const source = readFileSync(
      join(__dirname, 'services/documentation-query.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/EventBridge|StepFunctions|eventbridge|step-functions/i);
  });
});

function createStore() {
  const crypto = new ConsultationNoteSectionCryptoService();
  const queries: Array<Record<string, unknown>> = [];
  const addenda: Array<Record<string, unknown>> = [];
  const sections: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];
  const notifications: Array<Record<string, unknown>> = [];
  const cases = [{ id: CASE_ID, billingStatus: 'ClaimReady' }];

  const note = {
    id: NOTE_ID,
    tenantId: TENANT_A,
    visitId: VISIT_ID,
    encounterId: ENCOUNTER_ID,
    noteKind: LEGAL_NOTE_KIND,
    status: ConsultationNoteStatus.SIGNED,
    signedAt: new Date('2026-09-01T12:00:00.000Z'),
    signedById: CLINICIAN_ID,
    contentHash: Buffer.from('deadbeef', 'hex'),
    caseId: CASE_ID,
    deletedAt: null,
  };

  const encounter = {
    id: ENCOUNTER_ID,
    tenantId: TENANT_A,
    clinicianId: CLINICIAN_ID,
    deletedAt: null,
  };

  const appUser = {
    id: CLINICIAN_ID,
    tenantId: TENANT_A,
    deletedAt: null,
  };

  const prisma = {
    $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(prisma),
    consultationNote: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id === NOTE_ID && where.tenantId === TENANT_A && where.deletedAt == null) {
          return { ...note };
        }
        const addendum = addenda.find((row) => row.id === where.id);
        return addendum ? { ...addendum } : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const created = { id: `addendum-${addenda.length + 1}`, createdAt: new Date(), ...data };
        addenda.push(created);
        return created;
      },
    },
    documentationQuery: {
      findFirst: async ({ where, include }: { where: Record<string, unknown>; include?: unknown }) => {
        const row = queries.find((q) => q.id === where.id && q.tenantId === where.tenantId);
        if (!row) return null;
        return hydrateQuery(row, include);
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        queries.filter((q) => q.noteId === where.noteId && q.tenantId === where.tenantId),
      create: async ({ data, include }: { data: Record<string, unknown>; include?: unknown }) => {
        const created = {
          id: QUERY_ID,
          ...data,
          responseNoteId: null,
          respondedAt: null,
          closedAt: null,
        };
        queries.push(created);
        return hydrateQuery(created, include);
      },
      update: async ({
        where,
        data,
        include,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
        include?: unknown;
      }) => {
        const row = queries.find((q) => q.id === where.id);
        if (!row) throw new Error('missing query');
        Object.assign(row, data);
        return hydrateQuery(row, include);
      },
    },
    noteSection: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        sections.push({ ...data, deletedAt: null });
        return data;
      },
    },
    encounter: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id === ENCOUNTER_ID && where.tenantId === TENANT_A) return encounter;
        return null;
      },
    },
    appUser: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id === CLINICIAN_ID && where.tenantId === TENANT_A) return appUser;
        return null;
      },
    },
    notification: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        notifications.push(data);
        return data;
      },
    },
    auditEvent: {
      findFirst: async () => auditEvents[auditEvents.length - 1] ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        auditEvents.push(data);
        return data;
      },
    },
  };

  function hydrateQuery(row: Record<string, unknown>, include?: unknown) {
    const payload = { ...row, note: { ...note } };
    if (include && row.responseNoteId) {
      const addendum = addenda.find((a) => a.id === row.responseNoteId);
      const addendumSections = sections.filter((s) => s.noteId === row.responseNoteId);
      (payload as Record<string, unknown>).responseNote = addendum
        ? { ...addendum, sections: addendumSections }
        : null;
    }
    return payload;
  }

  return { prisma: prisma as never, note, queries, addenda, sections, auditEvents, notifications, cases };
}
