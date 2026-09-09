/**
 * WP-62 — the prior-authorization policy table (Step 1's entire input).
 *
 * ── Why this file exists ───────────────────────────────────────────────────
 * Before it, `prisma/seed.ts` seeded zero `prior_auth_policy` rows. The only
 * rows in any database came from the demo-run fixture, which seeds 99213 as
 * `Required` — the inverse of the contract, where 99213 is the canonical
 * `NotRequired` / `DHA-OPV-01` row. Since `NotRequired` is the *only* one of
 * the five outcomes that releases a service, a database seeded that way cannot
 * demonstrate the release path at all, and every WP-62 acceptance case lived
 * only inside unit-test mocks.
 *
 * ── Truth class ────────────────────────────────────────────────────────────
 * These rows are class C: Medexa PA-* demo policy. They are *not* certified
 * payer law and must never be presented as a DHA fee or policy schedule. They
 * are the seed pattern the contract specifies; production replaces them with
 * contracted Schedule-of-Benefit / TPA imports. `policyRef` is what makes each
 * determination citable, which is the point of the row.
 *
 * ── The deliberate omission ────────────────────────────────────────────────
 * CPT 95806 (home sleep apnea test) is NOT seeded, on purpose. Its absence is
 * the assertion: a service with no row must resolve to `UnableToDetermine` and
 * route to a human. Adding a row for it would delete the only test of the
 * honest-gap path. Do not "fix" this.
 *
 * ── Why payers are seeded here too ─────────────────────────────────────────
 * `PolicyLookupService` resolves a payer to its `payerCode` when a `Payer` row
 * exists, and otherwise falls back to a normalisation that lowercases and
 * strips punctuation. An override row keyed `DAMAN` would therefore silently
 * fail to match a lookup for a payer with no row, which normalises to `daman`.
 * Seeding the two override payers makes the exact-match path deterministic
 * rather than dependent on what else happens to be in the database.
 */

import type { PrismaClient } from '@prisma/client';

type Requirement = 'Required' | 'NotRequired' | 'Conditional' | 'ManualVerification';

export interface PriorAuthPolicyRow {
  /** '' means the payer-agnostic default. A payer-specific row overrides it. */
  payer: string;
  serviceCode: string;
  serviceLabel: string;
  requirement: Requirement;
  /**
   * The machine-evaluable gate, in the restricted DSL of
   * `infrastructure/rules-engine/conditions.ts` — NOT prose.
   *
   * This distinction is load-bearing and easy to get wrong.
   * `PolicyLookupService.evaluatePolicyCondition` catches every parse failure
   * and returns `{ ok: false, failed: true }`, so an unparseable condition is
   * indistinguishable from a clinical condition that genuinely was not met.
   * A prose clause here does not raise — it silently produces a wrong
   * determination. The grammar is pinned by `policy-condition-dsl.probe.spec.ts`;
   * note in particular that `and`/`or` must be lower case.
   *
   * Semantics: the condition states the criteria under which the requirement
   * holds. True ⇒ the gate is satisfied; false ⇒ the policy gate fails.
   *
   * Only `Conditional` rows carry one. An unconditional `Required` row states
   * its extra expectations through `requiredDocs`, which is what the
   * missing-documents diff can actually act on.
   */
  condition?: string;
  /**
   * The human-readable clause, kept beside the expression so the two cannot
   * drift. NOT persisted today: `prior_auth_policy` has no free-text column
   * for it, and the SOW's "surface the clause verbatim" requirement therefore
   * needs a nullable `condition_text` before a reviewer can cite the policy
   * wording rather than the expression.
   */
  clause?: string;
  /** REQUIRES: clause met ⇒ auth needed. EXEMPTS: clause met ⇒ auth waived. */
  conditionEffect?: 'REQUIRES' | 'EXEMPTS';
  requiredDocs: string[];
  policyRef: string;
}

/** The payers that publish an override. Seeded so exact-code matching resolves. */
export const OVERRIDE_PAYERS = [
  { payerCode: 'DAMAN', name: 'Daman National Health Insurance' },
  { payerCode: 'NEXTCARE', name: 'NEXTCARE' },
] as const;

/**
 * The 18 rows. Sixteen payer-agnostic defaults plus two payer overrides.
 * Ordered as the catalog presents them so a diff against it stays readable.
 */
export const PRIOR_AUTH_POLICY_ROWS: PriorAuthPolicyRow[] = [
  // ── Office visits: the release path ──────────────────────────────────────
  {
    payer: '',
    serviceCode: '99204',
    serviceLabel: 'New patient office visit',
    requirement: 'NotRequired',
    requiredDocs: [],
    policyRef: 'DHA-OPV-01',
  },
  {
    payer: '',
    serviceCode: '99213',
    serviceLabel: 'Established patient office visit',
    requirement: 'NotRequired',
    requiredDocs: [],
    policyRef: 'DHA-OPV-01',
  },
  {
    payer: '',
    serviceCode: '99214',
    serviceLabel: 'Established patient office visit, moderate complexity',
    requirement: 'NotRequired',
    requiredDocs: [],
    policyRef: 'DHA-OPV-01',
  },

  // ── Advanced imaging and diagnostics ─────────────────────────────────────
  {
    payer: '',
    serviceCode: '70551',
    serviceLabel: 'MRI brain without contrast',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-IMG-MRI',
  },
  {
    payer: '',
    serviceCode: '73221',
    serviceLabel: 'MRI upper-extremity joint',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-IMG-MRI',
  },
  {
    payer: '',
    serviceCode: '73721',
    serviceLabel: 'MRI lower-extremity joint',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-IMG-MRI',
  },
  {
    payer: '',
    serviceCode: '74177',
    serviceLabel: 'CT abdomen and pelvis with contrast',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-IMG-CT',
  },
  {
    payer: '',
    serviceCode: '93306',
    serviceLabel: 'Echocardiography, complete',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-CARD-ECHO',
  },
  {
    payer: '',
    serviceCode: '95910',
    serviceLabel: 'Nerve conduction studies',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-NEURO-NCS',
  },

  // ── Conditional rows: the clause is the row's reason for existing ────────
  {
    payer: '',
    serviceCode: '72148',
    serviceLabel: 'MRI lumbar spine without contrast',
    requirement: 'Conditional',
    condition: 'red_flags_present == true or conservative_care_weeks >= 6',
    clause:
      'Required unless red-flag symptoms are documented; otherwise required only where at least 6 weeks of conservative treatment is on file.',
    conditionEffect: 'REQUIRES',
    requiredDocs: ['Referral letter', 'Clinical notes', 'Conservative-treatment history'],
    policyRef: 'PA-IMG-MRI-SPINE',
  },
  {
    payer: '',
    serviceCode: '45378',
    serviceLabel: 'Colonoscopy, diagnostic',
    requirement: 'Conditional',
    condition: "screening_indication in ['diagnostic', 'symptomatic']",
    clause:
      'Not required for age-eligible routine screening; required for diagnostic or symptomatic indications.',
    conditionEffect: 'REQUIRES',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-GI-COLO',
  },
  {
    payer: '',
    serviceCode: '97110',
    serviceLabel: 'Therapeutic exercise (physiotherapy)',
    requirement: 'Conditional',
    condition: 'sessions_completed >= 6',
    clause:
      'First 6 sessions per episode are not gated; authorization is required beyond that cap.',
    conditionEffect: 'REQUIRES',
    requiredDocs: ['Referral letter', 'Treatment plan'],
    policyRef: 'PA-REHAB-PT',
  },

  // ── Procedures ───────────────────────────────────────────────────────────
  {
    payer: '',
    serviceCode: '29881',
    serviceLabel: 'Knee arthroscopy with meniscectomy',
    requirement: 'Required',
    requiredDocs: ['Operative plan', 'Previous imaging report'],
    policyRef: 'PA-ORTHO-ARTH',
  },
  {
    payer: '',
    serviceCode: '43235',
    serviceLabel: 'Upper GI endoscopy, diagnostic',
    requirement: 'Required',
    requiredDocs: ['Referral letter', 'Clinical notes'],
    policyRef: 'PA-GI-EGD',
  },
  {
    payer: '',
    serviceCode: '62323',
    serviceLabel: 'Lumbar epidural injection with imaging guidance',
    requirement: 'Required',
    requiredDocs: ['Conservative-treatment history', 'Clinical notes'],
    policyRef: 'PA-PAIN-ESI',
  },
  {
    payer: '',
    serviceCode: '66984',
    serviceLabel: 'Cataract removal with intraocular lens insertion',
    requirement: 'Required',
    requiredDocs: ['Visual-acuity assessment', 'Clinical notes'],
    policyRef: 'PA-OPHTH-CAT',
  },

  // ── Payer overrides. These two exist to prove precedence works. ──────────
  {
    // Tightens the default: Daman wants a prior ultrasound the default does not.
    payer: 'DAMAN',
    serviceCode: '74177',
    serviceLabel: 'CT abdomen and pelvis with contrast',
    requirement: 'Required',
    // No `condition`: the requirement is unconditional. The extra expectation
    // is a document, and `requiredDocs` is what the missing-documents diff can
    // act on — a failed condition would merely block, naming nothing to fix.
    clause:
      'Daman additionally requires a prior ultrasound report on file for non-emergency abdominal pain.',
    requiredDocs: ['Referral letter', 'Prior ultrasound report', 'Clinical notes'],
    policyRef: 'Daman PA-133',
  },
  {
    // Tightens a Conditional default into an unconditional Required.
    payer: 'NEXTCARE',
    serviceCode: '97110',
    serviceLabel: 'Therapeutic exercise (physiotherapy)',
    requirement: 'Required',
    // Gating "from the first session" is the *absence* of the default's
    // 6-session condition, so this row carries no condition at all. That is
    // precisely what makes it override the Conditional default.
    clause: 'NEXTCARE gates physiotherapy from the first session.',
    requiredDocs: ['Referral letter', 'Treatment plan'],
    policyRef: 'NEXTCARE PA-PT-01',
  },
];

/**
 * CPT 95806 is intentionally absent from the rows above. It is listed here so
 * the dictionary can still describe it — an order can be *placed* for a service
 * whose authorization status we cannot determine. That is the whole scenario.
 */
export const UNSEEDED_BY_DESIGN = [
  { code: '95806', description: 'Home sleep apnea test, unattended' },
] as const;

export async function seedPriorAuthPolicy(prisma: PrismaClient): Promise<void> {
  // 1. prior_auth_policy.service_code has an FK onto dict_cpt.code, so every
  //    referenced code must exist first or the insert fails on a fresh database.
  //    Several of these (70551, 73221, 73721, 29881, 45378) are absent from
  //    dict/cpt.json, which is why this is not merely defensive.
  const cptRows = [
    ...PRIOR_AUTH_POLICY_ROWS.map((r) => ({
      code: r.serviceCode,
      description: r.serviceLabel,
    })),
    ...UNSEEDED_BY_DESIGN.map((r) => ({ code: r.code, description: r.description })),
  ];
  const seen = new Set<string>();
  for (const row of cptRows) {
    if (seen.has(row.code)) continue;
    seen.add(row.code);
    await prisma.dictCpt.upsert({
      where: { code: row.code },
      create: { code: row.code, description: row.description, active: true },
      update: { description: row.description, active: true },
    });
  }

  // 2. The two payers that publish overrides.
  for (const payer of OVERRIDE_PAYERS) {
    await prisma.payer.upsert({
      where: { payerCode: payer.payerCode },
      create: { payerCode: payer.payerCode, name: payer.name, active: true },
      update: { name: payer.name, active: true },
    });
  }

  // 3. The policy rows themselves, keyed on the (payer, service_code) unique.
  for (const row of PRIOR_AUTH_POLICY_ROWS) {
    await prisma.priorAuthPolicy.upsert({
      where: {
        uniq_prior_auth_policy_payer_service: {
          payer: row.payer,
          serviceCode: row.serviceCode,
        },
      },
      create: {
        payer: row.payer,
        serviceCode: row.serviceCode,
        serviceLabel: row.serviceLabel,
        requirement: row.requirement,
        condition: row.condition ?? null,
        conditionEffect: row.conditionEffect ?? null,
        requiredDocs: row.requiredDocs,
        policyRef: row.policyRef,
        status: 'ACTIVE',
      },
      update: {
        serviceLabel: row.serviceLabel,
        requirement: row.requirement,
        condition: row.condition ?? null,
        conditionEffect: row.conditionEffect ?? null,
        requiredDocs: row.requiredDocs,
        policyRef: row.policyRef,
        status: 'ACTIVE',
        deletedAt: null,
      },
    });
  }

  const defaults = PRIOR_AUTH_POLICY_ROWS.filter((r) => r.payer === '').length;
  const overrides = PRIOR_AUTH_POLICY_ROWS.length - defaults;
  console.log(
    `Prior-auth policy seeded: ${defaults} default rows, ${overrides} payer overrides, ` +
      `95806 deliberately absent (UnableToDetermine path).`,
  );
}
