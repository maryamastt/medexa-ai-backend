import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { encryptPhi } from '../../infrastructure/database/phi-crypto';
import { hashValue } from '../patients/utils/emirates-id.util';
import {
  DEMO_RUN_APP_USER_ID,
  DEMO_RUN_CHECKIN_USER_ID,
  DEMO_RUN_CHECKIN_USER_SUB,
  DEMO_RUN_ELIGIBILITY_ROLE_ID,
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_PAYER_CODE,
  DEMO_RUN_TENANT_ID,
} from './demo-run.constants';
import { stableDemoUuid } from './demo-rule-definitions';
import { DEMO_PATIENT_PROFILES } from './profiles/demo-patient-profiles';

const DEMO_ROLE_KEY = 'DEMO_RUN_ELIGIBILITY';
const DEMO_OPERATOR_SUB = 'demo-run-seed-user';
const DEMO_CPT = '99213';
const DEMO_ICD = 'J02.9';
const DEMO_BRVR_IDS = ['ECL-VR-017', 'ECL-VR-014', 'ECL-VR-043'] as const;

const DEMO_SCOPES = [
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'preauth:read',
  'preauth:write',
  'preauth:submit',
  'agent:run',
  'claim:write',
  'claim:submit',
  'reconciliation:write',
  'denial:write',
  'clinical:write',
  'document:write',
] as const;

const BASE_ITEMS = [
  'tenant',
  'facility',
  'role',
  'app_user:reviewer',
  'app_user:operator',
  'user_role:reviewer',
  'user_role:operator',
  `payer:${DEMO_RUN_PAYER_CODE}`,
  `dict_cpt:${DEMO_CPT}`,
  `dict_icd10cm:${DEMO_ICD}`,
  `prior_auth_policy:${DEMO_RUN_PAYER_CODE}:${DEMO_CPT}`,
  ...DEMO_BRVR_IDS.map((id) => `brvr_rule:${id}`),
] as const;

export const LIVE_DEMO_REQUIRED_DATA_ITEMS = [
  ...BASE_ITEMS,
  ...DEMO_PATIENT_PROFILES.flatMap((profile) => [
    `patient:${profile.key}`,
    `coverage:${profile.key}`,
  ]),
] as const;

export type LiveDemoDataInspection = {
  existingItems: string[];
  missingItems: string[];
  unsafeItems: string[];
};

export type LiveDemoDataBootstrapReport = {
  mode: 'dry-run' | 'apply';
  requiredCount: number;
  existingCount: number;
  missingBefore: string[];
  appliedItems: string[];
  missingAfter: string[];
  unsafeItems: string[];
  complete: boolean;
};

export type LiveDemoDataOperations = {
  inspect: () => Promise<LiveDemoDataInspection>;
  applyMissing: (items: string[]) => Promise<void>;
};

/**
 * Narrow extraction of the committed demo-patient seed's runtime prerequisites.
 * Rules and versions remain exclusively owned by DemoRulesBootstrap; the broad
 * demo seed and optional RCM fixture are never invoked here.
 */
export async function runControlledLiveDemoDataBootstrap(
  operations: LiveDemoDataOperations,
  apply: boolean,
): Promise<LiveDemoDataBootstrapReport> {
  const before = await operations.inspect();
  const base = {
    mode: apply ? 'apply' as const : 'dry-run' as const,
    requiredCount: LIVE_DEMO_REQUIRED_DATA_ITEMS.length,
    existingCount: before.existingItems.length,
    missingBefore: [...before.missingItems],
    appliedItems: [] as string[],
    missingAfter: [...before.missingItems],
    unsafeItems: [...before.unsafeItems],
    complete: before.missingItems.length === 0 && before.unsafeItems.length === 0,
  };
  if (!apply || before.unsafeItems.length > 0 || before.missingItems.length === 0) return base;

  await operations.applyMissing(before.missingItems);
  const after = await operations.inspect();
  return {
    ...base,
    existingCount: after.existingItems.length,
    appliedItems: before.missingItems.filter((item) => after.existingItems.includes(item)),
    missingAfter: [...after.missingItems],
    unsafeItems: [...after.unsafeItems],
    complete: after.missingItems.length === 0 && after.unsafeItems.length === 0,
  };
}

@Injectable()
export class LiveDemoDataBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  async run(options: { apply: boolean }): Promise<LiveDemoDataBootstrapReport> {
    return this.prisma.runWithTenant(
      { tenantId: DEMO_RUN_TENANT_ID, role: 'service' },
      () => runControlledLiveDemoDataBootstrap({
        inspect: () => this.inspect(),
        applyMissing: (items) => this.applyMissing(new Set(items)),
      }, options.apply),
    );
  }

  private async inspect(): Promise<LiveDemoDataInspection> {
    const db = this.prisma.db;
    const [
      tenantById, tenantBySlug, facility, role,
      reviewerById, reviewerBySub, operatorById, operatorBySub,
      payer, cpt, icd, policy, brvr,
    ] = await Promise.all([
      db.tenant.findUnique({
        where: { id: DEMO_RUN_TENANT_ID },
        select: { id: true, slug: true, status: true, deletedAt: true },
      }),
      db.tenant.findUnique({
        where: { slug: 'demo-run' }, select: { id: true },
      }),
      db.facility.findUnique({
        where: { uniq_facility_tenant_code: {
          tenantId: DEMO_RUN_TENANT_ID, code: DEMO_RUN_FACILITY_ID,
        } },
        select: { id: true, active: true },
      }),
      db.role.findUnique({ where: { key: DEMO_ROLE_KEY }, select: { id: true, scopes: true } }),
      db.appUser.findUnique({
        where: { id: DEMO_RUN_CHECKIN_USER_ID },
        select: { id: true, tenantId: true, cognitoSub: true, status: true, deletedAt: true },
      }),
      db.appUser.findUnique({
        where: { cognitoSub: DEMO_RUN_CHECKIN_USER_SUB },
        select: { id: true, tenantId: true, cognitoSub: true, status: true, deletedAt: true },
      }),
      db.appUser.findUnique({
        where: { id: DEMO_RUN_APP_USER_ID },
        select: { id: true, tenantId: true, cognitoSub: true, status: true, deletedAt: true },
      }),
      db.appUser.findUnique({
        where: { cognitoSub: DEMO_OPERATOR_SUB },
        select: { id: true, tenantId: true, cognitoSub: true, status: true, deletedAt: true },
      }),
      db.payer.findUnique({
        where: { payerCode: DEMO_RUN_PAYER_CODE }, select: { id: true, active: true },
      }),
      db.dictCpt.findUnique({ where: { code: DEMO_CPT }, select: { code: true, active: true } }),
      db.dictIcd10cm.findUnique({ where: { code: DEMO_ICD }, select: { code: true, active: true } }),
      db.priorAuthPolicy.findUnique({
        where: { uniq_prior_auth_policy_payer_service: {
          payer: DEMO_RUN_PAYER_CODE, serviceCode: DEMO_CPT,
        } },
        select: { id: true, status: true, deletedAt: true, requiredDocs: true },
      }),
      db.brvrRule.findMany({
        where: { eclVrId: { in: [...DEMO_BRVR_IDS] } }, select: { eclVrId: true },
      }),
    ]);

    const existing = new Set<string>();
    const unsafe = new Set<string>();
    if (tenantById) {
      if (tenantById.slug !== 'demo-run' || tenantById.status !== 'ACTIVE' || tenantById.deletedAt) {
        unsafe.add('tenant:canonical_state_conflict');
      } else existing.add('tenant');
    }
    if (tenantBySlug && tenantBySlug.id !== DEMO_RUN_TENANT_ID) {
      unsafe.add('tenant:slug_conflict');
    }
    if (facility?.active) existing.add('facility');
    if (role) {
      const scopes = Array.isArray(role.scopes)
        ? role.scopes.filter((scope): scope is string => typeof scope === 'string')
        : [];
      if (DEMO_SCOPES.every((scope) => scopes.includes(scope))) existing.add('role');
    }
    this.classifyUser(
      'app_user:reviewer', DEMO_RUN_CHECKIN_USER_ID, DEMO_RUN_CHECKIN_USER_SUB,
      reviewerById, reviewerBySub, existing, unsafe,
    );
    this.classifyUser(
      'app_user:operator', DEMO_RUN_APP_USER_ID, DEMO_OPERATOR_SUB,
      operatorById, operatorBySub, existing, unsafe,
    );
    if (payer?.active) existing.add(`payer:${DEMO_RUN_PAYER_CODE}`);
    if (cpt?.active) existing.add(`dict_cpt:${DEMO_CPT}`);
    else if (cpt) unsafe.add(`dict_cpt:${DEMO_CPT}:inactive`);
    if (icd?.active) existing.add(`dict_icd10cm:${DEMO_ICD}`);
    else if (icd) unsafe.add(`dict_icd10cm:${DEMO_ICD}:inactive`);
    const requiredDocs = Array.isArray(policy?.requiredDocs) ? policy.requiredDocs : [];
    if (policy?.status === 'ACTIVE' && !policy.deletedAt &&
        requiredDocs.includes('Clinical notes')) {
      existing.add(`prior_auth_policy:${DEMO_RUN_PAYER_CODE}:${DEMO_CPT}`);
    }
    for (const row of brvr) existing.add(`brvr_rule:${row.eclVrId}`);

    if (role && reviewerById) {
      const mapping = await db.userRole.findUnique({
        where: { uniq_user_role: {
          tenantId: DEMO_RUN_TENANT_ID, userId: reviewerById.id, roleId: role.id,
        } }, select: { id: true },
      });
      if (mapping) existing.add('user_role:reviewer');
    }
    if (role && operatorById) {
      const mapping = await db.userRole.findUnique({
        where: { uniq_user_role: {
          tenantId: DEMO_RUN_TENANT_ID, userId: operatorById.id, roleId: role.id,
        } }, select: { id: true },
      });
      if (mapping) existing.add('user_role:operator');
    }

    for (const profile of DEMO_PATIENT_PROFILES) {
      const patientId = stableDemoUuid(`demo-patient-${profile.key}`);
      const patient = await db.patient.findUnique({
        where: { uniq_patient_tenant_emirates_id_hash: {
          tenantId: DEMO_RUN_TENANT_ID, emiratesIdHash: hashValue(profile.emiratesId),
        } }, select: { id: true, deletedAt: true },
      });
      const byId = await db.patient.findUnique({ where: { id: patientId }, select: { id: true } });
      if (byId && !patient) unsafe.add(`patient:${profile.key}:id_conflict`);
      const coverageId = stableDemoUuid(`demo-coverage-${profile.key}`);
      const coverageById = await db.coverage.findUnique({
        where: { id: coverageId }, select: { id: true },
      });
      if (!patient) {
        if (coverageById) unsafe.add(`coverage:${profile.key}:id_conflict`);
        continue;
      }
      if (!patient.deletedAt) existing.add(`patient:${profile.key}`);
      if (!payer) {
        if (coverageById) unsafe.add(`coverage:${profile.key}:id_conflict`);
        continue;
      }
      const coverage = await db.coverage.findUnique({
        where: { uniq_coverage_tenant_payer_member_hash: {
          tenantId: DEMO_RUN_TENANT_ID,
          payerId: payer.id,
          memberIdHash: hashValue(profile.memberId),
        } }, select: { id: true, patientId: true, status: true, deletedAt: true },
      });
      if (coverageById && coverageById.id !== coverage?.id) {
        unsafe.add(`coverage:${profile.key}:id_conflict`);
      }
      if (coverage && coverage.patientId !== patient.id) {
        unsafe.add(`coverage:${profile.key}:patient_conflict`);
      } else if (coverage?.status === 'ACTIVE' && !coverage.deletedAt) {
        existing.add(`coverage:${profile.key}`);
      }
    }

    const missingItems = LIVE_DEMO_REQUIRED_DATA_ITEMS.filter((item) => !existing.has(item));
    return {
      existingItems: [...existing].sort(),
      missingItems: [...missingItems].sort(),
      unsafeItems: [...unsafe].sort(),
    };
  }

  private classifyUser(
    key: string,
    id: string,
    cognitoSub: string,
    byId: {
      id: string; tenantId: string; cognitoSub: string; status: string; deletedAt: Date | null;
    } | null,
    bySub: {
      id: string; tenantId: string; cognitoSub: string; status: string; deletedAt: Date | null;
    } | null,
    existing: Set<string>,
    unsafe: Set<string>,
  ): void {
    if ((byId && (byId.cognitoSub !== cognitoSub || byId.tenantId !== DEMO_RUN_TENANT_ID)) ||
        (bySub && (bySub.id !== id || bySub.tenantId !== DEMO_RUN_TENANT_ID))) {
      unsafe.add(`${key}:identity_conflict`);
      return;
    }
    if (byId && bySub && byId.status === 'ACTIVE' && !byId.deletedAt) existing.add(key);
  }

  private async applyMissing(missing: Set<string>): Promise<void> {
    const db = this.prisma.db;
    if (missing.has('tenant')) {
      await db.tenant.create({ data: {
        id: DEMO_RUN_TENANT_ID,
        name: 'Demo Run Tenant',
        slug: 'demo-run',
        facilityLicense: DEMO_RUN_FACILITY_ID,
        status: 'ACTIVE',
        region: 'me-central-1',
        settings: {},
      } });
    }
    if (missing.has('facility')) {
      await db.facility.upsert({
        where: { uniq_facility_tenant_code: {
          tenantId: DEMO_RUN_TENANT_ID, code: DEMO_RUN_FACILITY_ID,
        } },
        create: {
          id: stableDemoUuid('demo-run-facility'), tenantId: DEMO_RUN_TENANT_ID,
          code: DEMO_RUN_FACILITY_ID, name: 'Demo Run Clinic', active: true,
        },
        update: { name: 'Demo Run Clinic', active: true },
      });
    }
    if (missing.has('role')) {
      const existingRole = await db.role.findUnique({ where: { key: DEMO_ROLE_KEY } });
      if (existingRole) {
        const scopes = Array.isArray(existingRole.scopes)
          ? existingRole.scopes.filter((scope): scope is string => typeof scope === 'string')
          : [];
        await db.role.update({
          where: { id: existingRole.id },
          data: {
            name: 'Demo Run Eligibility',
            scopes: [...new Set([...scopes, ...DEMO_SCOPES])],
          },
        });
      } else {
        await db.role.create({ data: {
          id: DEMO_RUN_ELIGIBILITY_ROLE_ID, key: DEMO_ROLE_KEY,
          name: 'Demo Run Eligibility', description: 'Demo Run Eligibility + Live Pipeline Lab',
          scopes: [...DEMO_SCOPES], isSystem: true,
        } });
      }
    }
    if (missing.has('app_user:reviewer')) {
      await db.appUser.upsert({
        where: { id: DEMO_RUN_CHECKIN_USER_ID },
        create: {
          id: DEMO_RUN_CHECKIN_USER_ID, tenantId: DEMO_RUN_TENANT_ID,
          cognitoSub: DEMO_RUN_CHECKIN_USER_SUB, email: 'eligibility.qa@medexa.local',
          displayName: 'Eligibility Reviewer', status: 'ACTIVE', mfaEnabled: false,
          createdBy: 'remediate:live-demo', updatedBy: 'remediate:live-demo',
        },
        update: {
          email: 'eligibility.qa@medexa.local', displayName: 'Eligibility Reviewer',
          status: 'ACTIVE', deletedAt: null, updatedBy: 'remediate:live-demo',
        },
      });
    }
    if (missing.has('app_user:operator')) {
      await db.appUser.upsert({
        where: { id: DEMO_RUN_APP_USER_ID },
        create: {
          id: DEMO_RUN_APP_USER_ID, tenantId: DEMO_RUN_TENANT_ID,
          cognitoSub: DEMO_OPERATOR_SUB, email: 'demo-run@medexa.local',
          displayName: 'Demo Run Operator', status: 'ACTIVE', mfaEnabled: false,
          createdBy: 'remediate:live-demo', updatedBy: 'remediate:live-demo',
        },
        update: {
          email: 'demo-run@medexa.local', displayName: 'Demo Run Operator',
          status: 'ACTIVE', deletedAt: null, updatedBy: 'remediate:live-demo',
        },
      });
    }
    const role = await db.role.findUniqueOrThrow({ where: { key: DEMO_ROLE_KEY } });
    if (missing.has('user_role:reviewer')) {
      await db.userRole.create({ data: {
        id: stableDemoUuid('demo-run-checkin-user-role'), tenantId: DEMO_RUN_TENANT_ID,
        userId: DEMO_RUN_CHECKIN_USER_ID, roleId: role.id,
      } });
    }
    if (missing.has('user_role:operator')) {
      await db.userRole.create({ data: {
        id: stableDemoUuid('demo-run-app-user-role'), tenantId: DEMO_RUN_TENANT_ID,
        userId: DEMO_RUN_APP_USER_ID, roleId: role.id,
      } });
    }
    if (missing.has(`dict_cpt:${DEMO_CPT}`)) {
      await db.dictCpt.create({ data: {
        code: DEMO_CPT, description: 'Office visit, established patient', active: true,
      } });
    }
    if (missing.has(`dict_icd10cm:${DEMO_ICD}`)) {
      await db.dictIcd10cm.create({ data: {
        code: DEMO_ICD, description: 'Acute pharyngitis, unspecified', active: true,
      } });
    }
    if (missing.has(`payer:${DEMO_RUN_PAYER_CODE}`)) {
      await db.payer.upsert({
        where: { payerCode: DEMO_RUN_PAYER_CODE },
        create: {
          payerCode: DEMO_RUN_PAYER_CODE, name: 'NextCare Demo',
          license: 'INS-NC-DEMO', type: 'INSURANCE', active: true,
        },
        update: { active: true, deletedAt: null },
      });
    }
    if (missing.has(`prior_auth_policy:${DEMO_RUN_PAYER_CODE}:${DEMO_CPT}`)) {
      await db.priorAuthPolicy.upsert({
        where: { uniq_prior_auth_policy_payer_service: {
          payer: DEMO_RUN_PAYER_CODE, serviceCode: DEMO_CPT,
        } },
        create: {
          payer: DEMO_RUN_PAYER_CODE, serviceCode: DEMO_CPT,
          serviceLabel: 'Office visit, established patient', requirement: 'Required',
          requiredDocs: ['Clinical notes'], policyRef: 'NEXTCARE-DEMO-99213', status: 'ACTIVE',
        },
        update: { requiredDocs: ['Clinical notes'], status: 'ACTIVE', deletedAt: null },
      });
    }

    const brvrDefinitions = [
      { id: 'ECL-VR-017', object: 'Diagnosis', element: 'Type', rule: 'A claim must have exactly one Principal Diagnosis.' },
      { id: 'ECL-VR-014', object: 'Claim', element: 'Gross', rule: 'Gross amount must be greater than or equal to PatientShare + Net.' },
      { id: 'ECL-VR-043', object: 'Activity', element: 'Clinician', rule: 'Clinician ID must be a valid DHA license format.' },
    ] as const;
    for (const definition of brvrDefinitions) {
      if (!missing.has(`brvr_rule:${definition.id}`)) continue;
      await db.brvrRule.create({ data: {
        id: stableDemoUuid(`demo-brvr-${definition.id}`), eclVrId: definition.id,
        object: definition.object, element: definition.element, rule: definition.rule,
        transactions: ['Claim.Submission'], local: true,
      } });
    }

    const payer = await db.payer.findUniqueOrThrow({ where: { payerCode: DEMO_RUN_PAYER_CODE } });
    for (const profile of DEMO_PATIENT_PROFILES) {
      const patientKey = `patient:${profile.key}`;
      if (missing.has(patientKey)) {
        const emiratesIdHash = hashValue(profile.emiratesId);
        const canonical = {
          mrn: profile.mrn,
          emiratesId: profile.emiratesId,
          fullName: profile.patientName,
          emiratesIdEnc: new Uint8Array(encryptPhi(profile.emiratesId)!),
          fullNameEnc: new Uint8Array(encryptPhi(profile.patientName)!),
          dateOfBirth: new Date(`${profile.dateOfBirth}T00:00:00.000Z`),
          gender: profile.gender,
          nationality: 'AE',
          source: 'DEMO_RUN',
          updatedBy: 'remediate:live-demo',
          deletedAt: null,
        };
        await db.patient.upsert({
          where: { uniq_patient_tenant_emirates_id_hash: {
            tenantId: DEMO_RUN_TENANT_ID, emiratesIdHash,
          } },
          create: {
            ...canonical,
            id: stableDemoUuid(`demo-patient-${profile.key}`),
            tenantId: DEMO_RUN_TENANT_ID,
            emiratesIdHash,
            createdBy: 'remediate:live-demo',
          },
          update: canonical,
        });
      }
      if (!missing.has(`coverage:${profile.key}`)) continue;
      const patient = await db.patient.findUniqueOrThrow({
        where: { uniq_patient_tenant_emirates_id_hash: {
          tenantId: DEMO_RUN_TENANT_ID, emiratesIdHash: hashValue(profile.emiratesId),
        } },
      });
      const memberIdHash = hashValue(profile.memberId);
      const canonical = {
        patientId: patient.id,
        memberId: profile.memberId,
        memberIdEnc: new Uint8Array(encryptPhi(profile.memberId)!),
        planName: `DEMO-${profile.key}`,
        networkStatus: 'IN_NETWORK',
        status: 'ACTIVE',
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: new Date('2026-12-31T00:00:00.000Z'),
        updatedBy: 'remediate:live-demo',
        deletedAt: null,
      };
      await db.coverage.upsert({
        where: { uniq_coverage_tenant_payer_member_hash: {
          tenantId: DEMO_RUN_TENANT_ID, payerId: payer.id, memberIdHash,
        } },
        create: {
          ...canonical,
          id: stableDemoUuid(`demo-coverage-${profile.key}`),
          tenantId: DEMO_RUN_TENANT_ID,
          payerId: payer.id,
          memberIdHash,
          createdBy: 'remediate:live-demo',
        },
        update: canonical,
      });
    }
  }
}
