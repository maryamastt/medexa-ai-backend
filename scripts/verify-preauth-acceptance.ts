/**
 * Phase 5 — the WP-62 acceptance matrix, run against the live database.
 *
 * ── Why a script and not another unit test ─────────────────────────────────
 * `prior-auth-policy-seed.conformance.spec.ts` asserts over the exported seed
 * array, and `policy-lookup.conformance.spec.ts` asserts over hand-built
 * fixtures. Both can pass while the database is empty, the payer rows are
 * missing, or effective-dating quietly excludes every row — which is exactly
 * the state this project was in.
 *
 * This drives the *real* `PolicyLookupService` against the *real* seeded
 * database. It is the only check here that would have caught the original
 * defect, and the only one that exercises payer resolution, ACTIVE filtering
 * and effective-date windows together.
 *
 * Run: npm run verify:preauth
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PolicyLookupService } from '../src/modules/preauth/services/policy-lookup.service';
import type { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { AuthRequirement } from '../src/modules/rules/constants/rule-enums';

const DATABASE_URL =
  process.env.VERIFY_DATABASE_URL ??
  'postgresql://medexa:medexa@localhost:5432/medexa';

const pool = new Pool({ connectionString: DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

/**
 * PolicyLookupService only reaches for `.enabled` and `.raw`. Handing it a real
 * PrismaClient through that shape keeps the service's own logic in the path —
 * precedence, payer normalisation, ACTIVE filtering, effective dating — rather
 * than re-implementing it in the checker and proving only that I can write the
 * same bug twice.
 */
const prismaShim = { enabled: true, raw: prisma } as unknown as PrismaService;
const lookup = new PolicyLookupService(prismaShim);

interface Case {
  name: string;
  payer: string | null;
  serviceCode: string;
  expect: {
    requirement: AuthRequirement;
    policyRef?: string | null;
    releases?: boolean;
    docIncludes?: string;
    docExcludes?: string;
    hasCondition?: boolean;
  };
  /** Why this case is in the contract, printed on failure. */
  proves: string;
}

const CASES: Case[] = [
  {
    name: '99213, any payer → the only releasing outcome',
    payer: 'DAMAN',
    serviceCode: '99213',
    expect: {
      requirement: AuthRequirement.NOT_REQUIRED,
      policyRef: 'DHA-OPV-01',
      releases: true,
    },
    proves:
      'Only NotRequired releases a service. If this fails the gate can never ' +
      'let anything through, which is how the demo seed had it.',
  },
  {
    name: '74177 + DAMAN → payer override wins',
    payer: 'DAMAN',
    serviceCode: '74177',
    expect: {
      requirement: AuthRequirement.REQUIRED,
      policyRef: 'Daman PA-133',
      releases: false,
      docIncludes: 'Prior ultrasound report',
    },
    proves: 'A payer-specific row beats the payer-agnostic default (SOW §3.3).',
  },
  {
    name: '74177 + a payer with no row → default row, override does not leak',
    payer: 'SUKOON',
    serviceCode: '74177',
    expect: {
      requirement: AuthRequirement.REQUIRED,
      policyRef: 'PA-IMG-CT',
      releases: false,
      docExcludes: 'Prior ultrasound report',
    },
    proves:
      "Daman's extra document must not be demanded of other payers. A leak " +
      'here invents a requirement the payer never published.',
  },
  {
    name: '97110 + NEXTCARE → override tightens Conditional into Required',
    payer: 'NEXTCARE',
    serviceCode: '97110',
    expect: {
      requirement: AuthRequirement.REQUIRED,
      policyRef: 'NEXTCARE PA-PT-01',
      releases: false,
    },
    proves:
      'The two rows carry different requirements. Folding them would produce ' +
      'neither — gating from session one is the whole point of the override.',
  },
  {
    name: '97110 default → Conditional with its cap',
    payer: 'SUKOON',
    serviceCode: '97110',
    expect: {
      requirement: AuthRequirement.CONDITIONAL,
      policyRef: 'PA-REHAB-PT',
      releases: false,
      hasCondition: true,
    },
    proves: 'The 6-session cap survives as the cross-payer default.',
  },
  {
    name: '72148 → Conditional, clause present',
    payer: 'SUKOON',
    serviceCode: '72148',
    expect: {
      requirement: AuthRequirement.CONDITIONAL,
      policyRef: 'PA-IMG-MRI-SPINE',
      releases: false,
      hasCondition: true,
    },
    proves:
      'A Conditional with no condition is undecidable: the reviewer is told ' +
      '"it depends" and not what it depends on.',
  },
  {
    name: '95806 → UnableToDetermine (the honest gap)',
    payer: 'DAMAN',
    serviceCode: '95806',
    expect: {
      requirement: AuthRequirement.UNABLE_TO_DETERMINE,
      policyRef: null,
      releases: false,
    },
    proves:
      'No row must resolve to UnableToDetermine and route to a human — never ' +
      'to NotRequired, which would deliver an unauthorized service.',
  },
  {
    name: 'unknown payer + unlisted service → still UnableToDetermine',
    payer: 'NO-SUCH-PAYER',
    serviceCode: '95806',
    expect: { requirement: AuthRequirement.UNABLE_TO_DETERMINE, releases: false },
    proves: 'Fails closed on two unknowns at once.',
  },
];

/** Payer strings that should all reach the same Daman override row. */
const PAYER_ALIASES = ['DAMAN', 'Daman National Health Insurance'];

async function main(): Promise<void> {
  console.log(`\nWP-62 acceptance matrix → ${DATABASE_URL.replace(/:[^:@/]+@/, ':***@')}\n`);

  let failures = 0;

  for (const c of CASES) {
    const row = await lookup.lookup(c.payer, c.serviceCode);
    const problems: string[] = [];

    if (row.requirement !== c.expect.requirement) {
      problems.push(`requirement ${row.requirement} ≠ ${c.expect.requirement}`);
    }
    if (c.expect.policyRef !== undefined && (row.policyRef ?? null) !== c.expect.policyRef) {
      problems.push(`policyRef ${row.policyRef ?? 'null'} ≠ ${c.expect.policyRef}`);
    }
    if (c.expect.releases !== undefined) {
      const releases = row.requirement === AuthRequirement.NOT_REQUIRED;
      if (releases !== c.expect.releases) {
        problems.push(`releases=${releases}, expected ${c.expect.releases}`);
      }
    }
    if (c.expect.docIncludes && !row.requiredDocs.includes(c.expect.docIncludes)) {
      problems.push(`requiredDocs missing "${c.expect.docIncludes}"`);
    }
    if (c.expect.docExcludes && row.requiredDocs.includes(c.expect.docExcludes)) {
      problems.push(`requiredDocs leaked "${c.expect.docExcludes}"`);
    }
    if (c.expect.hasCondition && !row.condition?.trim()) {
      problems.push('condition is empty');
    }

    if (problems.length) {
      failures += 1;
      console.log(`  FAIL  ${c.name}`);
      for (const p of problems) console.log(`        ${p}`);
      console.log(`        why it matters: ${c.proves}`);
    } else {
      console.log(`  ok    ${c.name}`);
    }
  }

  // ── Payer resolution ─────────────────────────────────────────────────────
  // The lookup matches a Payer row by payerCode OR name, and otherwise falls
  // back to a normalisation that lowercases and strips punctuation. Whether an
  // alias reaches the override is therefore a property of the data, not the
  // code, and worth stating out loud rather than assuming.
  console.log('\nPayer alias resolution for 74177:');
  for (const alias of PAYER_ALIASES) {
    const row = await lookup.lookup(alias, '74177');
    const hit = row.policyRef === 'Daman PA-133';
    console.log(`  ${hit ? 'ok   ' : 'MISS '} "${alias}" → ${row.policyRef ?? 'null'}`);
    if (!hit) failures += 1;
  }
  // Lower-case 'daman' matches neither payerCode nor name, so it normalises to
  // 'daman' and finds no policy row keyed that way. Recorded, not asserted:
  // it is a real sharp edge for any caller that passes a display string.
  const lower = await lookup.lookup('daman', '74177');
  console.log(
    `  note  "daman" (lower-case) → ${lower.policyRef ?? 'null'}` +
      `${lower.policyRef === 'Daman PA-133' ? '' : '  ← falls through to the default row'}`,
  );

  // ── Condition evaluation ─────────────────────────────────────────────────
  console.log('\n72148 condition against clinical facts:');
  const spine = await lookup.lookup('SUKOON', '72148');
  const factSets: Array<[string, Record<string, unknown>, boolean]> = [
    ['9 weeks conservative care, no red flags', { conservative_care_weeks: 9, red_flags_present: false }, true],
    ['red flags present, no waiting period', { conservative_care_weeks: 0, red_flags_present: true }, true],
    ['2 weeks, no red flags', { conservative_care_weeks: 2, red_flags_present: false }, false],
  ];
  for (const [label, facts, want] of factSets) {
    const r = lookup.evaluatePolicyCondition(spine.condition, facts);
    const got = r.ok;
    const good = got === want && !r.skipped;
    if (!good) failures += 1;
    console.log(`  ${good ? 'ok   ' : 'FAIL '} ${label} → ok=${got} failed=${r.failed} skipped=${r.skipped}`);
  }

  failures += await verifyOrderChain();

  console.log(
    failures === 0
      ? '\nAll acceptance cases pass against the live database.\n'
      : `\n${failures} failing check(s).\n`,
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

/**
 * Phase 3 against the live database: place an order on a visit and confirm it
 * lands held, undetermined, and resolvable to the right policy row.
 *
 * This runs at the service layer rather than over HTTP on purpose. The routes
 * are Cognito-guarded, and standing up a token would test the identity provider
 * — not whether placing an order produces an order the agent can actually read.
 * Scope enforcement is already covered by `preauth.auth.e2e.spec.ts`.
 */
async function verifyOrderChain(): Promise<number> {
  console.log('\nOrder chain (visit → order → requirement):');
  let failures = 0;

  const tenantId = '11111111-1111-4111-8111-111111111111';
  const damanCoverage = 'aa000001-0000-4000-8000-00000000da01';
  const marker = `VERIFY-${Date.now().toString(36).toUpperCase()}`;
  let visitId: string | null = null;

  try {
    const patient = await prisma.patient.findFirst({
      where: { tenantId },
      select: { id: true },
    });
    const clinician = await prisma.appUser.findFirst({ select: { id: true } });
    const coverage = await prisma.coverage.findFirst({
      where: { id: damanCoverage },
      select: { id: true },
    });
    if (!patient || !clinician || !coverage) {
      console.log('  SKIP  foundation fixtures missing — run npm run db:seed');
      return 1;
    }

    const visit = await prisma.visit.create({
      data: {
        tenantId,
        patientId: patient.id,
        coverageId: coverage.id,
        facilityId: 'LOCAL-CLINIC-001',
        department: marker,
        departmentKey: marker.toLowerCase(),
        visitType: 'Outpatient',
        registeredOn: new Date(),
        checkedInAt: new Date(),
        checkedInById: clinician.id,
      },
      select: { id: true },
    });
    visitId = visit.id;

    const { ServiceOrderService } = await import(
      '../src/modules/encounters/services/service-order.service'
    );
    const orders = new ServiceOrderService({
      enabled: true,
      db: prisma,
    } as unknown as PrismaService);

    const order = await orders.create(tenantId, visit.id, clinician.id, {
      code: '74177',
      description: 'CT abdomen and pelvis with contrast',
      units: 1,
    });

    // Blocked by default, requirement undetermined — the intake must not decide.
    const held = order.releaseState === 'Blocked';
    const undetermined = order.authRequirement === 'UnableToDetermine';
    if (!held) failures += 1;
    if (!undetermined) failures += 1;
    console.log(`  ${held ? 'ok   ' : 'FAIL '} order created held (releaseState=${order.releaseState})`);
    console.log(
      `  ${undetermined ? 'ok   ' : 'FAIL '} requirement undetermined at intake ` +
        `(authRequirement=${order.authRequirement})`,
    );

    // An encounter had to be opened for it — encounter_id is NOT NULL.
    const hasEncounter = Boolean(order.encounterId);
    if (!hasEncounter) failures += 1;
    console.log(`  ${hasEncounter ? 'ok   ' : 'FAIL '} encounter opened for the order`);

    // And the order is now resolvable to the Daman override via its coverage.
    const resolved = await lookup.lookup('DAMAN', order.code);
    const correct = resolved.policyRef === 'Daman PA-133';
    if (!correct) failures += 1;
    console.log(
      `  ${correct ? 'ok   ' : 'FAIL '} order resolves to ${resolved.policyRef ?? 'null'} ` +
        `(${resolved.requirement})`,
    );

    // An unknown CPT must 422 rather than surfacing the dict_cpt FK as a 500.
    let rejected = false;
    try {
      await orders.create(tenantId, visit.id, clinician.id, {
        code: '00000',
        description: 'Not a real service',
      });
    } catch (err) {
      rejected = (err as { status?: number }).status === 422;
    }
    if (!rejected) failures += 1;
    console.log(`  ${rejected ? 'ok   ' : 'FAIL '} unknown CPT rejected as 422, not a 500`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  chain threw: ${(err as Error).message}`);
  } finally {
    // Leave the database as we found it — a verification run that accumulates
    // visits makes the next run's queue counts meaningless.
    if (visitId) {
      await prisma.serviceOrder.deleteMany({ where: { visitId } });
      await prisma.encounter.deleteMany({ where: { visitId } });
      await prisma.visit.delete({ where: { id: visitId } }).catch(() => undefined);
    }
  }

  return failures;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
