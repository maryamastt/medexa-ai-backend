/**
 * Fixtures the manual pre-auth simulation needs, and nothing more.
 *
 * ── Why this is separate from prior-auth-policy.seed.ts ────────────────────
 * That file seeds *reference data* — the policy table is the same lookup for
 * every tenant and belongs in any database. This file seeds *a scenario*: one
 * patient holding three coverages, so a person can pick a payer in the console
 * and watch precedence decide the outcome. Reference data and demo scenarios
 * ageing together in one file is how the demo-run fixture ended up asserting
 * that 99213 requires authorization.
 *
 * ── Why three payers ───────────────────────────────────────────────────────
 * Precedence is only observable by contrast. DAMAN and NEXTCARE each publish an
 * override; SUKOON deliberately publishes none. Picking SUKOON and DAMAN for
 * the same CPT 74177 is the whole WP-62 acceptance case rendered as two clicks
 * — one resolves to `Daman PA-133` with an extra document demanded, the other
 * to the cross-payer default with no such demand.
 *
 * A payer with no override is therefore load-bearing, not filler. Without it
 * every choice hits an override and the default row is never exercised.
 */

import type { PrismaClient } from '@prisma/client';
import { encryptPhi } from '../../src/infrastructure/database/phi-crypto';
import { hashValue } from '../../src/modules/patients/utils/emirates-id.util';

/** Stable ids so the console can hard-reference a scenario between resets. */
export const SIMULATION = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  patientId: '44444444-4444-4444-8444-444444444444',
  coverages: {
    DAMAN: 'aa000001-0000-4000-8000-00000000da01',
    NEXTCARE: 'aa000002-0000-4000-8000-00000000ec01',
    SUKOON: 'aa000003-0000-4000-8000-00000000c001',
  },
} as const;

/**
 * SUKOON exists only so that "a payer with no override" is selectable. It is a
 * real row rather than a null coverage because a self-pay visit has no payer at
 * all, and a lookup with no payer can never demonstrate that an override was
 * correctly *not* applied.
 */
const SIMULATION_PAYERS = [
  {
    payerCode: 'DAMAN',
    name: 'Daman National Health Insurance',
    note: 'publishes an override on 74177 (Daman PA-133)',
  },
  {
    payerCode: 'NEXTCARE',
    name: 'NEXTCARE',
    note: 'publishes an override on 97110 (NEXTCARE PA-PT-01)',
  },
  {
    payerCode: 'SUKOON',
    name: 'Sukoon Insurance',
    note: 'publishes no override — every lookup falls to the cross-payer default',
  },
] as const;

/**
 * The scopes the manual chain needs, granted to the seeded clinician.
 *
 * ── The trap this closes ───────────────────────────────────────────────────
 * Local auth is "soft": with no bearer token the guard invents a principal and
 * projects `DEV_LOCAL_ROLE` (default `reviewer`) into scopes, so unauthenticated
 * calls work. But the moment `x-user-sub` names a real `app_user` — and the
 * seeded clinician's sub is exactly the one a developer would send — the guard
 * stops inventing and uses that row's roles instead. A user with no role rows
 * therefore has *fewer* rights than an anonymous caller, and every route 403s.
 *
 * That is a genuinely confusing failure: authenticating harder makes it worse.
 * Granting the seeded clinician a role removes the trap, and is also the honest
 * shape — the order's `orderedBy` must reference a real user, so the person
 * placing orders has to exist anyway.
 */
const SIMULATION_ROLE = {
  key: 'local-reviewer',
  /** Must match a ROLE_SCOPES key — `name` is what the scope projection reads. */
  name: 'reviewer',
  description: 'Local simulation role: run the pre-auth chain end to end.',
  scopes: [
    'eligibility:read',
    'eligibility:run',
    'clinical:read',
    'clinical:write',
    'preauth:read',
    'preauth:run',
    'preauth:write',
    'preauth:approve',
    'preauth:submit',
    'rules:read',
    'agent:read',
    'agent:run',
  ],
} as const;

async function grantSimulationRole(
  prisma: PrismaClient,
  tenantId: string,
): Promise<void> {
  const role = await prisma.role.upsert({
    where: { key: SIMULATION_ROLE.key },
    create: {
      key: SIMULATION_ROLE.key,
      name: SIMULATION_ROLE.name,
      description: SIMULATION_ROLE.description,
      scopes: [...SIMULATION_ROLE.scopes],
      isSystem: false,
    },
    update: {
      name: SIMULATION_ROLE.name,
      scopes: [...SIMULATION_ROLE.scopes],
    },
  });

  const users = await prisma.appUser.findMany({
    where: { tenantId, deletedAt: null },
    select: { id: true, cognitoSub: true },
  });

  for (const user of users) {
    const existing = await prisma.userRole.findFirst({
      where: { userId: user.id, roleId: role.id },
      select: { id: true },
    });
    if (existing) continue;
    await prisma.userRole.create({
      data: { tenantId, userId: user.id, roleId: role.id },
    });
  }

  console.log(
    `Pre-auth simulation: role '${SIMULATION_ROLE.name}' granted to ` +
      `${users.length} seeded user(s) — x-user-sub now authorises the full chain.`,
  );
}

export async function seedPreauthSimulation(prisma: PrismaClient): Promise<void> {
  const tenantId = SIMULATION.tenantId;
  await grantSimulationRole(prisma, tenantId);

  const patient = await prisma.patient.findFirst({
    where: { id: SIMULATION.patientId, tenantId },
    select: { id: true },
  });
  if (!patient) {
    console.log(
      'Pre-auth simulation: foundation patient not found — run the foundation ' +
        'seed first. Skipping coverage fixtures.',
    );
    return;
  }

  for (const p of SIMULATION_PAYERS) {
    const payer = await prisma.payer.upsert({
      where: { payerCode: p.payerCode },
      create: { payerCode: p.payerCode, name: p.name, active: true },
      update: { name: p.name, active: true },
    });

    const memberId = `MEM-${p.payerCode}-0001`;
    const memberIdEnc = encryptPhi(memberId);
    if (!memberIdEnc) {
      throw new Error(`Failed to encrypt member id for ${p.payerCode}`);
    }

    const coverageId =
      SIMULATION.coverages[p.payerCode as keyof typeof SIMULATION.coverages];

    const existing = await prisma.coverage.findFirst({
      where: { tenantId, payerId: payer.id, memberIdHash: hashValue(memberId) },
      select: { id: true },
    });

    if (existing) continue;

    await prisma.coverage.create({
      data: {
        id: coverageId,
        tenantId,
        patientId: patient.id,
        payerId: payer.id,
        memberIdEnc,
        memberIdHash: hashValue(memberId),
        planName: `${p.name} — simulation plan`,
        networkStatus: 'InNetwork',
        status: 'ACTIVE',
      },
    });
  }

  console.log(
    `Pre-auth simulation: ${SIMULATION_PAYERS.length} payers with coverages ` +
      `(DAMAN + NEXTCARE publish overrides, SUKOON does not — the contrast is the demo).`,
  );
}
