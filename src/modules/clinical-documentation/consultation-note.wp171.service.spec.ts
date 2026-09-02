import { BadRequestException, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  CaseBillingStatus,
  CaseWorkflowStep,
  LegalNoteSection,
  LEGAL_NOTE_KIND,
  WP171_AUDIT_ACTION,
} from './consultation-note.constants';
import { RcmPipelineHandoffStatus, wp31IdempotencyKey } from '../rcm-pipeline/rcm-pipeline.constants';
import { ConsultationNoteContentHashService } from './services/consultation-note-content-hash.service';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteSignatureReadinessService } from './services/consultation-note-signature-readiness.service';
import { ConsultationNoteSigningService } from './services/consultation-note-signing.service';
import { SigningClinicianLicenceService } from './services/signing-clinician-licence.service';
import { TimeBasedCptService } from '../service-orders/services/time-based-cpt.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VISIT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CLINICIAN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const PAYER_ID = '10101010-1010-4101-8101-101010101010';
const COVERAGE_ID = '20202020-2020-4202-8202-202020202020';
const PATIENT_ID = '30303030-3030-4303-8303-303030303030';

describe('ConsultationNoteSigningService (WP-171)', () => {
  const actor = {
    id: CLINICIAN_ID,
    email: 'clinician@test.local',
    firstName: 'Clin',
    lastName: 'Ician',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'CLINICIAN' },
    permissions: ['clinical:sign'],
  };

  let store: ReturnType<typeof createStore>;
  let signing: ConsultationNoteSigningService;

  beforeEach(() => {
    store = createStore();
    const crypto = new ConsultationNoteSectionCryptoService();
    const clinicianLicence = new SigningClinicianLicenceService(store.prisma as never);
    const readiness = new ConsultationNoteSignatureReadinessService(
      crypto,
      new ConsultationNoteCompletenessService(),
      new TimeBasedCptService(),
      clinicianLicence,
    );
    signing = new ConsultationNoteSigningService(
      store.prisma as never,
      new ConsultationNoteContentHashService(),
      readiness,
      clinicianLicence,
    );
  });

  function fillAllSections() {
    for (const section of Object.values(LegalNoteSection) as LegalNoteSection[]) {
      store.upsertSection(section, `${section} text`);
    }
  }

  it('reports readiness blocking reasons for incomplete sections', async () => {
    const readiness = await signing.getSignatureReadiness(TENANT_A, NOTE_ID, actor);
    expect(readiness.sectionsComplete).toBe(false);
    expect(readiness.ready).toBe(false);
    expect(readiness.blockingReasons.join(' ')).toContain('Missing required sections');
  });

  it('cannot sign with fewer than five sections', async () => {
    store.upsertSection(LegalNoteSection.HPI, 'Only HPI');
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('cannot sign with empty mandatory section', async () => {
    fillAllSections();
    store.upsertSection(LegalNoteSection.MDM, '   ');
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('cannot sign wrong noteKind', async () => {
    (store.note as { noteKind: string }).noteKind = 'SOAP';
    fillAllSections();
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('cannot sign cross-tenant note', async () => {
    fillAllSections();
    await expect(signing.signConsultationNote(TENANT_B, NOTE_ID, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('cannot sign without clinician DHA licence on AppUser', async () => {
    fillAllSections();
    store.appUser.dhaLicenceId = null;
    const readiness = await signing.getSignatureReadiness(TENANT_A, NOTE_ID, actor);
    expect(readiness.clinicianLicenceAvailable).toBe(false);
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects signing when encounter licence does not match authenticated clinician', async () => {
    fillAllSections();
    store.encounter.clinicianId = 'DHA-P-9999999';
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('blocks sign when performed time-based order is below CPT minimum', async () => {
    fillAllSections();
    store.orders.push({
      id: '99999999-9999-4999-8999-999999999999',
      code: '99213',
      performedAt: new Date(),
      startedAt: new Date('2026-09-01T10:00:00.000Z'),
      endedAt: new Date('2026-09-01T10:14:00.000Z'),
      measuredMinutes: 14,
      units: null,
      isTimeBased: true,
      cptCode: timeBasedCpt(),
    });
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('permits signature at exactly the CPT minimum measured duration', async () => {
    fillAllSections();
    store.orders.push({
      ...validPerformedOrder(),
      measuredMinutes: 15,
      units: 1,
      endedAt: new Date('2026-09-01T10:15:00.000Z'),
    });
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.status).toBe(ConsultationNoteStatus.SIGNED);
  });

  it('permits signature with valid performed time-based order', async () => {
    fillAllSections();
    store.orders.push(validPerformedOrder());
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.status).toBe(ConsultationNoteStatus.SIGNED);
    expect(result.signerLicenceId).toBe('DHA-P-1234567');
    expect(result.caseId).toBeTruthy();
  });

  it('persists deterministic content hash and server-controlled signature metadata', async () => {
    fillAllSections();
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.signedById).toBe(CLINICIAN_ID);
    expect(result.contentHash).toHaveLength(64);
    expect(store.note.signedAt).toBeInstanceOf(Date);
    expect(store.note.status).toBe(ConsultationNoteStatus.SIGNED);
  });

  it('creates Case at READY_FOR_ELIGIBILITY workflow step with Pending status', async () => {
    fillAllSections();
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(store.cases).toHaveLength(1);
    expect(store.cases[0].consultationNoteId).toBe(NOTE_ID);
    expect(store.cases[0].workflowStep).toBe(CaseWorkflowStep.READY_FOR_ELIGIBILITY);
    expect(store.cases[0].status).toBe('Pending');
    expect(result.workflowStep).toBe(CaseWorkflowStep.READY_FOR_ELIGIBILITY);
    expect(result.caseId).toBe(store.cases[0].id);
  });

  it('transitions ServiceDelivered to ClaimReady when performed orders exist', async () => {
    fillAllSections();
    store.orders.push(validPerformedOrder());
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.billingStatus).toBe(CaseBillingStatus.CLAIM_READY);
  });

  it('does not move unrelated billing states to ClaimReady', async () => {
    fillAllSections();
    store.cases.push({
      id: '88888888-8888-4888-8888-888888888888',
      consultationNoteId: NOTE_ID,
      billingStatus: CaseBillingStatus.NOT_STARTED,
      workflowStep: 'ELIGIBILITY',
      status: 'Pending',
    });
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.billingStatus).toBe(CaseBillingStatus.NOT_STARTED);
  });

  it('writes audit event in signing transaction', async () => {
    fillAllSections();
    await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    const signingAudit = store.auditEvents.find((event) => event.action === WP171_AUDIT_ACTION);
    expect(signingAudit).toBeDefined();
    expect(signingAudit!.detail).toContain(NOTE_ID);
    expect(store.auditEvents.some((event) => event.action === 'RCM_PIPELINE_HANDOFF_CREATED')).toBe(true);
  });

  it('does not duplicate Case on repeated sign', async () => {
    fillAllSections();
    const first = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    const second = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(store.cases).toHaveLength(1);
    expect(second.alreadySigned).toBe(true);
    expect(second.caseId).toBe(first.caseId);
  });

  it('transitions ServiceDelivered billing to ClaimReady when case already exists', async () => {
    fillAllSections();
    store.cases.push({
      id: '88888888-8888-4888-8888-888888888888',
      consultationNoteId: NOTE_ID,
      billingStatus: CaseBillingStatus.SERVICE_DELIVERED,
      workflowStep: 'ELIGIBILITY',
    });
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(result.billingStatus).toBe(CaseBillingStatus.CLAIM_READY);
    expect(store.cases[0].workflowStep).toBe(CaseWorkflowStep.READY_FOR_ELIGIBILITY);
  });

  it('rolls back signed note when Case creation fails', async () => {
    fillAllSections();
    store.failCaseCreate = true;
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toThrow(
      'Case create failed',
    );
    expect(store.note.status).toBe('DRAFT');
    expect(store.cases).toHaveLength(0);
    expect(store.auditEvents).toHaveLength(0);
    expect(store.handoffs).toHaveLength(0);
  });

  it('creates PENDING RCM handoff atomically with first sign', async () => {
    fillAllSections();
    const result = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(store.handoffs).toHaveLength(1);
    expect(store.handoffs[0].status).toBe(RcmPipelineHandoffStatus.PENDING);
    expect(result.rcmHandoff.created).toBe(true);
    expect(result.rcmHandoff.idempotencyKey).toBe(
      wp31IdempotencyKey(TENANT_A, result.caseId),
    );
  });

  it('reuses existing RCM handoff on repeated sign', async () => {
    fillAllSections();
    const first = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    const second = await signing.signConsultationNote(TENANT_A, NOTE_ID, actor);
    expect(store.handoffs).toHaveLength(1);
    expect(second.rcmHandoff.id).toBe(first.rcmHandoff.id);
    expect(second.rcmHandoff.created).toBe(false);
  });

  it('rolls back signed note when durable handoff persistence fails', async () => {
    fillAllSections();
    store.failHandoffCreate = true;
    await expect(signing.signConsultationNote(TENANT_A, NOTE_ID, actor)).rejects.toThrow(
      'Handoff create failed',
    );
    expect(store.note.status).toBe('DRAFT');
    expect(store.cases).toHaveLength(0);
    expect(store.handoffs).toHaveLength(0);
  });

  it('does not reference EventBridge or Step Functions (WP-31 boundary)', () => {
    const source = readFileSync(
      join(__dirname, 'services/consultation-note-signing.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/EventBridge|StepFunctions|eventbridge|step-functions/i);
  });
});

function timeBasedCpt() {
  return {
    code: '99213',
    active: true,
    isTimeBased: true,
    timeMinimumMinutes: 15,
    timeUnitMinutes: 15,
  };
}

function validPerformedOrder() {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    code: '99213',
    performedAt: new Date('2026-09-01T10:30:00.000Z'),
    startedAt: new Date('2026-09-01T10:00:00.000Z'),
    endedAt: new Date('2026-09-01T10:30:00.000Z'),
    measuredMinutes: 30,
    units: 2,
    isTimeBased: true,
    cptCode: timeBasedCpt(),
  };
}

function createStore() {
  const crypto = new ConsultationNoteSectionCryptoService();
  const sections: Array<{ section: string; bodyEnc: Uint8Array }> = [];
  const orders: Array<Record<string, unknown>> = [];
  const cases: Array<Record<string, unknown>> = [];
  const auditEvents: Array<Record<string, unknown>> = [];
  const handoffs: Array<Record<string, unknown>> = [];
  let failCaseCreate = false;
  let failHandoffCreate = false;

  const note = {
    id: NOTE_ID,
    tenantId: TENANT_A,
    visitId: VISIT_ID,
    encounterId: ENCOUNTER_ID,
    noteKind: LEGAL_NOTE_KIND,
    status: 'DRAFT',
    signedAt: null as Date | null,
    signedById: null as string | null,
    signerLicenceId: null as string | null,
    contentHash: null as Buffer | null,
    caseId: null as string | null,
    deletedAt: null,
  };

  const appUser: { id: string; tenantId: string; dhaLicenceId: string | null; deletedAt: null; status: string } = {
    id: CLINICIAN_ID,
    tenantId: TENANT_A,
    dhaLicenceId: 'DHA-P-1234567',
    deletedAt: null,
    status: 'ACTIVE',
  };

  const encounter = {
    id: ENCOUNTER_ID,
    tenantId: TENANT_A,
    patientId: PATIENT_ID,
    coverageId: COVERAGE_ID,
    clinicianId: 'DHA-P-1234567',
    caseId: null as string | null,
    deletedAt: null,
  };

  const visit = {
    id: VISIT_ID,
    tenantId: TENANT_A,
    patientId: PATIENT_ID,
    coverageId: COVERAGE_ID,
    eligibilityReference: '',
    deletedAt: null,
    coverage: { payerId: PAYER_ID },
  };

  const upsertSection = (section: string, narrative: string) => {
    const bodyEnc = crypto.encryptNarrativeForStorage(narrative);
    const existing = sections.find((row) => row.section === section);
    if (existing) {
      existing.bodyEnc = bodyEnc;
      return;
    }
    sections.push({ section, bodyEnc });
  };

  const prisma: {
    $transaction: (fn: (tx: typeof prisma) => Promise<unknown>) => Promise<unknown>;
    consultationNote: {
      findFirst: (args: Record<string, unknown>) => Promise<unknown>;
      update: (args: Record<string, unknown>) => Promise<unknown>;
    };
    encounter: {
      findFirst: (args: Record<string, unknown>) => Promise<unknown>;
      update: (args: Record<string, unknown>) => Promise<unknown>;
    };
    serviceOrder: {
      findMany: () => Promise<Array<Record<string, unknown>>>;
    };
    visit: {
      findFirst: () => Promise<typeof visit>;
    };
    case: {
      findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
      create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
      update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    auditEvent: {
      findFirst: () => Promise<Record<string, unknown> | null>;
      create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    appUser: {
      findFirst: (args: Record<string, unknown>) => Promise<typeof appUser | null>;
    };
    rcmPipelineHandoff: {
      findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
      create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
  } = {
    $transaction: async (fn: (tx: typeof prisma) => Promise<unknown>) => {
      const snapshot = {
        note: { ...note },
        casesLength: cases.length,
        auditLength: auditEvents.length,
        handoffsLength: handoffs.length,
      };
      try {
        return await fn(prisma);
      } catch (error) {
        Object.assign(note, snapshot.note);
        cases.splice(snapshot.casesLength);
        auditEvents.splice(snapshot.auditLength);
        handoffs.splice(snapshot.handoffsLength);
        throw error;
      }
    },
    consultationNote: {
      findFirst: async ({ where, include }: { where: Record<string, unknown>; include?: { sections?: { where?: Record<string, unknown> } } }) => {
        if (where.id !== NOTE_ID || where.deletedAt != null) return null;
        if (where.tenantId && where.tenantId !== TENANT_A) return null;
        const payload = { ...note, sections: sections.map((row) => ({ ...row, deletedAt: null })) };
        return include?.sections ? payload : note;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        if (where.id !== NOTE_ID) throw new Error('missing note');
        Object.assign(note, data);
        return note;
      },
    },
    encounter: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id !== ENCOUNTER_ID) return null;
        if (where.tenantId && where.tenantId !== TENANT_A) return null;
        return encounter;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(encounter, data);
        return encounter;
      },
    },
    serviceOrder: {
      findMany: async () => orders,
    },
    visit: {
      findFirst: async () => visit,
    },
    case: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.consultationNoteId) {
          return cases.find((row) => row.consultationNoteId === where.consultationNoteId) ?? null;
        }
        if (where.id) return cases.find((row) => row.id === where.id) ?? null;
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (failCaseCreate) throw new Error('Case create failed');
        const row = {
          id: '77777777-7777-4777-8777-777777777777',
          status: 'Pending',
          ...data,
        };
        cases.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = cases.find((item) => item.id === where.id);
        if (!row) throw new Error('missing case');
        Object.assign(row, data);
        return row;
      },
    },
    appUser: {
      findFirst: async ({ where }: { where: { id?: string; tenantId?: string } }) => {
        if (where.id !== appUser.id) return null;
        if (where.tenantId && where.tenantId !== TENANT_A) return null;
        return appUser;
      },
    },
    auditEvent: {
      findFirst: async () => auditEvents[auditEvents.length - 1] ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        auditEvents.push(data);
        return data;
      },
    },
    rcmPipelineHandoff: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.idempotencyKey) {
          return handoffs.find((row) => row.idempotencyKey === where.idempotencyKey) ?? null;
        }
        if (where.tenantId && where.caseId) {
          return (
            handoffs.find(
              (row) => row.tenantId === where.tenantId && row.caseId === where.caseId,
            ) ?? null
          );
        }
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (failHandoffCreate) throw new Error('Handoff create failed');
        const row = {
          id: `handoff-${handoffs.length + 1}`,
          attempts: 0,
          executionArn: null,
          ...data,
        };
        handoffs.push(row);
        return row;
      },
    },
  };

  return {
    prisma,
    note,
    encounter,
    appUser,
    sections,
    orders,
    cases,
    auditEvents,
    handoffs,
    upsertSection,
    get failCaseCreate() {
      return failCaseCreate;
    },
    set failCaseCreate(value: boolean) {
      failCaseCreate = value;
    },
    get failHandoffCreate() {
      return failHandoffCreate;
    },
    set failHandoffCreate(value: boolean) {
      failHandoffCreate = value;
    },
  };
}
