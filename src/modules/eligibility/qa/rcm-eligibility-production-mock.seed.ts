/**
 * In-repo Eligibility QA scenarios mapped to production RCM references
 * RCM-SCN-001 / 002 / 025 / 026.
 *
 * SOURCE OF TRUTH (this worktree):
 *   src/modules/eligibility/qa/eligibility-qa-scenarios.ts
 *
 * There is NO separate production RCM JSON fixture in this repository.
 * This importer filters that TS fixture — it does not load an external JSON.
 * External production-fixture integration remains separate if/when that file
 * is added to the repo.
 *
 * Loads ONLY the Eligibility subset — no claim/denial/payment scenarios.
 *
 * Safety: requires RCM_PRODUCTION_MOCK_SEED=true.
 * Idempotent upserts by stable synthetic IDs / natural keys. No truncates.
 */
import { randomUUID } from 'crypto';
import { EligibilityOutcome as PrismaEligibilityOutcome } from '@prisma/client';
import {
  ELIGIBILITY_QA_SCENARIOS,
  type EligibilityQaScenario,
  type EligibilityQaScenarioKey,
} from './eligibility-qa-scenarios';
import { hashPhi } from '../../../infrastructure/database/phi-crypto';

export const RCM_PRODUCTION_MOCK_SEED_ENV = 'RCM_PRODUCTION_MOCK_SEED' as const;

export const RCM_ELIGIBILITY_SCENARIO_KEYS = [
  'NOT_ELIGIBLE',
  'ELIGIBLE',
  'AMBIGUOUS',
  'EMERGENCY_BYPASS',
] as const satisfies readonly EligibilityQaScenarioKey[];

export type RcmEligibilityScenarioKey = (typeof RCM_ELIGIBILITY_SCENARIO_KEYS)[number];

const TENANT_SLUG = 'rcm-eligibility-mock';
const TENANT_ID = 'a1111111-1111-4111-8111-111111111111';
const USER_ID = 'a2222222-2222-4222-8222-222222222222';
const ROLE_KEY = 'rcm_eligibility_mock_reader';
const PAYER_CODE = 'RCM-MOCK-PAYER';

const OUTCOME_BY_KEY: Record<
  RcmEligibilityScenarioKey,
  { api: string; prisma: PrismaEligibilityOutcome; rcm: string }
> = {
  NOT_ELIGIBLE: {
    api: 'NOT_ELIGIBLE',
    prisma: PrismaEligibilityOutcome.NotEligible,
    rcm: 'RCM-SCN-001',
  },
  ELIGIBLE: {
    api: 'ELIGIBLE',
    prisma: PrismaEligibilityOutcome.Eligible,
    rcm: 'RCM-SCN-002',
  },
  AMBIGUOUS: {
    api: 'AMBIGUOUS',
    prisma: PrismaEligibilityOutcome.Ambiguous,
    rcm: 'RCM-SCN-025',
  },
  EMERGENCY_BYPASS: {
    api: 'BYPASSED',
    prisma: PrismaEligibilityOutcome.Bypassed,
    rcm: 'RCM-SCN-026',
  },
};

export function isRcmProductionMockSeedAllowed(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[RCM_PRODUCTION_MOCK_SEED_ENV] === 'true';
}

export function assertRcmProductionMockSeedAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isRcmProductionMockSeedAllowed(env)) {
    throw new Error(
      `RCM Eligibility production-mock seed is disabled. Set ${RCM_PRODUCTION_MOCK_SEED_ENV}=true to run explicitly. No database writes were performed.`,
    );
  }
}

export function rcmEligibilityFixtureScenarios(): EligibilityQaScenario[] {
  return ELIGIBILITY_QA_SCENARIOS.filter((s) =>
    (RCM_ELIGIBILITY_SCENARIO_KEYS as readonly string[]).includes(s.key),
  );
}

export type RcmEligibilityMockPrisma = {
  $transaction: <T>(fn: (tx: RcmEligibilityMockTx) => Promise<T>) => Promise<T>;
};

export type RcmEligibilityMockTx = {
  tenant: {
    findUnique: (args: { where: { id?: string; slug?: string } }) => Promise<{ id: string; slug: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; slug?: string }>;
  };
  role: {
    findUnique: (args: { where: { key: string } }) => Promise<{ id: string; scopes: unknown } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; scopes?: unknown }>;
  };
  appUser: {
    findUnique: (args: { where: { cognitoSub: string } }) => Promise<{ id: string; tenantId: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string; tenantId?: string }>;
  };
  userRole: {
    findUnique: (args: { where: { uniq_user_role: { tenantId: string; userId: string; roleId: string } } }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  facility: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  payer: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  patient: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  coverage: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  visit: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
    update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  eligibilityCheck: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  eligibilityReview: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  eligibilityBypass: {
    findFirst: (args: { where: Record<string, unknown> }) => Promise<{ id: string } | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
};

export type RcmEligibilityMockSeedResult = {
  tenantId: string;
  scenarios: Array<{
    key: RcmEligibilityScenarioKey;
    rcmReference: string;
    visitId: string;
    eligibilityCheckId: string;
    outcome: string;
    created: {
      visit: boolean;
      check: boolean;
      review: boolean;
      bypass: boolean;
    };
  }>;
};

function stableUuid(seed: string): string {
  // Deterministic UUID-like id from scenario key (not cryptographic).
  const hex = Buffer.from(seed.padEnd(16, '0')).toString('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function seedRcmEligibilityProductionMock(
  prisma: RcmEligibilityMockPrisma,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RcmEligibilityMockSeedResult> {
  assertRcmProductionMockSeedAllowed(env);

  return prisma.$transaction(async (tx) => {
    let tenant = await tx.tenant.findUnique({ where: { id: TENANT_ID } });
    if (!tenant) {
      const bySlug = await tx.tenant.findUnique({ where: { slug: TENANT_SLUG } });
      if (bySlug && bySlug.id !== TENANT_ID) {
        throw new Error(
          `RCM mock tenant slug "${TENANT_SLUG}" exists under different id ${bySlug.id}`,
        );
      }
      tenant = {
        ...(await tx.tenant.create({
          data: {
            id: TENANT_ID,
            name: 'RCM Eligibility Mock',
            slug: TENANT_SLUG,
            status: 'ACTIVE',
          },
        })),
        slug: TENANT_SLUG,
      };
    }

    let role = await tx.role.findUnique({ where: { key: ROLE_KEY } });
    if (!role) {
      role = {
        ...(await tx.role.create({
          data: {
            key: ROLE_KEY,
            name: 'RCM_ELIGIBILITY_MOCK_READER',
            scopes: ['eligibility:read'],
          },
        })),
        scopes: ['eligibility:read'],
      };
    }

    let user = await tx.appUser.findUnique({
      where: { cognitoSub: 'rcm-eligibility-mock-user' },
    });
    if (!user) {
      user = {
        ...(await tx.appUser.create({
          data: {
            id: USER_ID,
            tenantId: TENANT_ID,
            cognitoSub: 'rcm-eligibility-mock-user',
            email: 'rcm.eligibility.mock@medexa.local',
            displayName: 'RCM Eligibility Mock User',
            status: 'ACTIVE',
          },
        })),
        tenantId: TENANT_ID,
      };
    } else if (user.tenantId !== TENANT_ID) {
      throw new Error('RCM mock user cognito_sub belongs to another tenant');
    }

    const userId = user.id;
    const roleId = role.id;

    const ur = await tx.userRole.findUnique({
      where: {
        uniq_user_role: {
          tenantId: TENANT_ID,
          userId,
          roleId,
        },
      },
    });
    if (!ur) {
      await tx.userRole.create({
        data: { tenantId: TENANT_ID, userId, roleId },
      });
    }

    let facility = await tx.facility.findFirst({
      where: { tenantId: TENANT_ID, code: 'RCM-MOCK-FAC' },
    });
    if (!facility) {
      facility = await tx.facility.create({
        data: {
          id: stableUuid('facility-rcm-mock'),
          tenantId: TENANT_ID,
          code: 'RCM-MOCK-FAC',
          name: 'RCM Mock Facility',
          active: true,
        },
      });
    }

    let payer = await tx.payer.findFirst({ where: { payerCode: PAYER_CODE } });
    if (!payer) {
      payer = await tx.payer.create({
        data: {
          id: stableUuid('payer-rcm-mock'),
          payerCode: PAYER_CODE,
          name: 'RCM Mock Payer',
          active: true,
        },
      });
    }

    const scenarios: RcmEligibilityMockSeedResult['scenarios'] = [];

    for (const scenario of rcmEligibilityFixtureScenarios()) {
      const key = scenario.key as RcmEligibilityScenarioKey;
      const meta = OUTCOME_BY_KEY[key];
      const eidHash = hashPhi(scenario.emiratesId);
      const memberHash = hashPhi(scenario.memberId);

      let patient = await tx.patient.findFirst({
        where: { tenantId: TENANT_ID, mrn: scenario.mrn },
      });
      const patientCreated = !patient;
      if (!patient) {
        patient = await tx.patient.create({
          data: {
            id: stableUuid(`patient-${scenario.mrn}`),
            tenantId: TENANT_ID,
            mrn: scenario.mrn,
            emiratesId: scenario.emiratesId,
            emiratesIdEnc: Buffer.from(scenario.emiratesId),
            emiratesIdHash: eidHash,
            fullName: scenario.patientName,
            fullNameEnc: Buffer.from(scenario.patientName),
            dateOfBirth: new Date(scenario.dateOfBirth),
            gender: scenario.gender,
          },
        });
      }

      let coverage = await tx.coverage.findFirst({
        where: {
          tenantId: TENANT_ID,
          payerId: payer.id,
          memberIdHash: memberHash,
        },
      });
      if (!coverage) {
        coverage = await tx.coverage.create({
          data: {
            id: stableUuid(`coverage-${scenario.mrn}`),
            tenantId: TENANT_ID,
            payerId: payer.id,
            patientId: patient.id,
            memberIdHash: memberHash,
            memberIdEnc: Buffer.from(scenario.memberId),
            status: scenario.coverageStatus,
            planName: `MEDEXA-QA-SCENARIO-${scenario.planMarker}`,
          },
        });
      }

      let visit = await tx.visit.findFirst({
        where: {
          tenantId: TENANT_ID,
          patientId: patient.id,
          departmentKey: scenario.departmentKey,
        },
      });
      const visitCreated = !visit;
      if (!visit) {
        visit = await tx.visit.create({
          data: {
            id: stableUuid(`visit-${scenario.mrn}`),
            tenantId: TENANT_ID,
            patientId: patient.id,
            coverageId: coverage.id,
            facilityId: 'RCM-MOCK-FAC',
            department: scenario.department,
            departmentKey: scenario.departmentKey,
            visitType: scenario.visitType,
            requestedCptCode: scenario.requestedCptCode,
            serviceDescription: scenario.serviceDescription,
            benefitCategory: scenario.benefitCategory,
            registeredOn: new Date('2026-06-15'),
            checkedInAt: new Date('2026-06-15T08:00:00.000Z'),
            checkedInById: userId,
            eligibilityState: meta.prisma,
            eligibilityReference: null,
          },
        });
      }

      let check = await tx.eligibilityCheck.findFirst({
        where: {
          tenantId: TENANT_ID,
          visitId: visit.id,
          idempotencyKey: `rcm-mock:${meta.rcm}`,
        },
      });
      const checkCreated = !check;
      if (!check) {
        check = await tx.eligibilityCheck.create({
          data: {
            id: stableUuid(`check-${scenario.mrn}`),
            tenantId: TENANT_ID,
            visitId: visit.id,
            coverageId: coverage.id,
            department: scenario.department,
            outcome: meta.api,
            status: meta.api === 'PENDING' ? 'CHECKING' : 'COMPLETED',
            verificationMethod: 'rcm-production-mock',
            networkStatus: 'UNKNOWN',
            authRequired: false,
            explanation: `Synthetic ${meta.rcm} (${key})`,
            source: 'MOCK',
            readinessScore: meta.api === 'ELIGIBLE' || meta.api === 'BYPASSED' ? 100 : 40,
            requestedCptCode: scenario.requestedCptCode,
            serviceDescription: scenario.serviceDescription,
            benefitCategory: scenario.benefitCategory,
            idempotencyKey: `rcm-mock:${meta.rcm}`,
            isCurrent: true,
            completedAt: new Date(),
          },
        });
      }

      await tx.visit.update({
        where: { id: visit.id },
        data: {
          eligibilityState: meta.prisma,
          eligibilityReference: check.id,
        },
      });

      let reviewCreated = false;
      if (key === 'AMBIGUOUS') {
        const existingReview = await tx.eligibilityReview.findFirst({
          where: {
            tenantId: TENANT_ID,
            eligibilityCheckId: check.id,
          },
        });
        if (!existingReview) {
          await tx.eligibilityReview.create({
            data: {
              id: stableUuid(`review-${scenario.mrn}`),
              tenantId: TENANT_ID,
              visitId: visit.id,
              eligibilityCheckId: check.id,
              reason: 'RCM-SCN-025 ambiguous payer candidates',
              priority: 'NORMAL',
              status: 'OPEN',
            },
          });
          reviewCreated = true;
        }
      }

      let bypassCreated = false;
      if (key === 'EMERGENCY_BYPASS') {
        const existingBypass = await tx.eligibilityBypass.findFirst({
          where: {
            tenantId: TENANT_ID,
            bypassCheckId: check.id,
          },
        });
        if (!existingBypass) {
          await tx.eligibilityBypass.create({
            data: {
              id: stableUuid(`bypass-${scenario.mrn}`),
              tenantId: TENANT_ID,
              visitId: visit.id,
              bypassCheckId: check.id,
              justification: 'RCM-SCN-026 synthetic emergency bypass audit',
              authorizedById: userId,
            },
          });
          bypassCreated = true;
        }
      }

      scenarios.push({
        key,
        rcmReference: meta.rcm,
        visitId: visit.id,
        eligibilityCheckId: check.id,
        outcome: meta.api,
        created: {
          visit: visitCreated,
          check: checkCreated,
          review: reviewCreated,
          bypass: bypassCreated,
        },
      });
      void patientCreated;
      void randomUUID;
    }

    return { tenantId: TENANT_ID, scenarios };
  });
}
