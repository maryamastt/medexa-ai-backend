import { PolicyLookupService } from './policy-lookup.service';
import { AuthRequirement } from '../../rules/constants/rule-enums';

/**
 * WP-62 — the requirement-determination contract, tested against the real
 * `PolicyLookupService.lookup`.
 *
 * ── Why this file exists separately ────────────────────────────────────────
 * `policy-lookup.spec.ts` is titled "WP-62 Conformance Cases" but every one of
 * its nine cases calls `evaluatePolicyCondition` — expression evaluation, which
 * is a different method answering a different question. The lookup contract
 * itself (precedence, the five-value vocabulary, fail-open-to-UnableToDetermine,
 * verbatim clause surfacing, effective dating) was asserted nowhere. That is the
 * gap this closes; the older file has been retitled to say what it tests.
 *
 * ── Why a stub client and not the Postgres harness ─────────────────────────
 * What is under test is the *selection* rule — which of several candidate rows
 * governs — not Prisma's ability to filter. Feeding the candidate set directly
 * makes each case state its own fixture in three lines, and makes the
 * precedence assertions unambiguous: the override and the default are both
 * present and active, so "the override won" cannot be confused with "the
 * default was missing". The date filtering is the one thing a stub cannot
 * honestly cover, so that case asserts the `where` clause the service builds
 * instead of pretending to evaluate it — see the last describe block.
 *
 * ── On the SOW's illustrative policy refs ──────────────────────────────────
 * SOW §3.3 names refs like `Daman PA-133` and `NEXTCARE PA-PT-01`. The seeded
 * baseline deliberately does NOT use them: `scripts/seed-verified-public-baseline-v1.ts`
 * carries `DAM-CT-PAIN-NO-US-REQ` with the note "replaces rejected PA-133",
 * i.e. PA-133 was rejected as unverifiable against the published payer
 * document and a verified citation put in its place. Asserting the SOW's
 * literal strings would therefore pin a citation the project has decided is
 * wrong. These cases assert the *behaviour* the acceptance table describes —
 * payer override beats payer-agnostic default, unlisted service yields
 * UnableToDetermine, Conditional surfaces its clause verbatim — with the
 * refs left as fixture values.
 */

type PolicyRow = {
  id: string;
  payer: string;
  serviceCode: string;
  requirement: string;
  policyRef: string | null;
  condition: string | null;
  conditionEffect: string | null;
  manualVerificationContact: string | null;
  requiredDocs: unknown;
  status: string;
};

function row(over: Partial<PolicyRow> & { payer: string; requirement: string }): PolicyRow {
  return {
    id: `pol-${over.payer || 'default'}-${over.requirement}`,
    serviceCode: '74177',
    policyRef: null,
    condition: null,
    conditionEffect: null,
    manualVerificationContact: null,
    requiredDocs: [],
    status: 'ACTIVE',
    ...over,
  };
}

interface Harness {
  service: PolicyLookupService;
  /** The `where` object the service passed to `priorAuthPolicy.findMany`. */
  lastWhere(): Record<string, unknown> | undefined;
}

/**
 * @param policies candidate rows the query is to return
 * @param payers   payer register rows; absent means the fallback normalizer runs
 */
function harness(policies: PolicyRow[], payers: Array<{ payerCode: string; name: string }> = []): Harness {
  let capturedWhere: Record<string, unknown> | undefined;
  const prisma = {
    enabled: true,
    raw: {
      payer: {
        findFirst: async ({ where }: any) => {
          const wanted: string[] = (where.OR ?? [])
            .map((o: any) => o.payerCode ?? o.name ?? o.id)
            .filter(Boolean);
          return payers.find((p) => wanted.includes(p.payerCode) || wanted.includes(p.name)) ?? null;
        },
      },
      priorAuthPolicy: {
        findMany: async ({ where }: any) => {
          capturedWhere = where;
          return policies;
        },
      },
    },
  };
  return {
    service: new PolicyLookupService(prisma as never),
    lastWhere: () => capturedWhere,
  };
}

const DEFAULT_74177 = row({
  id: 'pol-default-74177',
  payer: '',
  requirement: AuthRequirement.REQUIRED,
  policyRef: 'DHA-IMG-CT-01',
});

describe('WP-62 lookup — payer override precedence', () => {
  it('prefers the payer-specific row over an active payer-agnostic default', async () => {
    // The acceptance case: a Daman CT-abdomen order must resolve to Daman's own
    // row. Both rows are active and both match the service code, so this can
    // only pass if precedence is implemented — not if the default is absent.
    const damanOverride = row({
      id: 'pol-daman-74177',
      payer: 'DAMAN',
      requirement: AuthRequirement.REQUIRED,
      policyRef: '[S8] 2013-MN-0016',
      requiredDocs: ['Physician report', 'Prior imaging'],
    });
    const { service } = harness([DEFAULT_74177, damanOverride], [
      { payerCode: 'DAMAN', name: 'Daman' },
    ]);

    const out = await service.lookup('Daman', '74177');

    expect(out.found).toBe(true);
    expect(out.policyId).toBe('pol-daman-74177');
    expect(out.policyRef).toBe('[S8] 2013-MN-0016');
    expect(out.requiredDocs).toEqual(['Physician report', 'Prior imaging']);
  });

  it('lets a payer override tighten a Conditional default into Required', async () => {
    /*
      The NEXTCARE physiotherapy case. The interesting half is that the two rows
      carry *different requirements*: if precedence silently folded them the way
      layer outcomes fold within a layer, the answer would be the stricter of the
      two by luck rather than by rule. Here the override is what is returned
      because it is the override, and the assertion on `condition` proves it —
      the default's 6-session clause must not survive.
    */
    const { service } = harness(
      [
        row({
          id: 'pol-default-97110',
          serviceCode: '97110',
          payer: '',
          requirement: AuthRequirement.CONDITIONAL,
          condition: 'sessions_completed >= 6',
          policyRef: 'PA-REHAB-PT',
        }),
        row({
          id: 'pol-nextcare-97110',
          serviceCode: '97110',
          payer: 'NEXTCARE',
          requirement: AuthRequirement.REQUIRED,
          policyRef: '[S12]',
        }),
      ],
      [{ payerCode: 'NEXTCARE', name: 'Nextcare' }],
    );

    const out = await service.lookup('Nextcare', '97110');

    expect(out.requirement).toBe(AuthRequirement.REQUIRED);
    expect(out.policyId).toBe('pol-nextcare-97110');
    expect(out.condition).toBeNull();
  });

  it('falls back to the payer-agnostic default when the payer has no row', async () => {
    const { service } = harness([DEFAULT_74177], [{ payerCode: 'ENAYA', name: 'ENAYA' }]);
    const out = await service.lookup('ENAYA', '74177');
    expect(out.policyId).toBe('pol-default-74177');
    expect(out.requirement).toBe(AuthRequirement.REQUIRED);
  });

  it('resolves an unregistered payer name by normalisation rather than failing', async () => {
    // No payer register row, so `normalizePayer` runs: "Nextcare Ltd." → "nextcare".
    // A row keyed on that normalised form must still be reachable, or every payer
    // missing from the register would silently receive the default.
    const { service } = harness([
      DEFAULT_74177,
      row({ id: 'pol-norm-74177', payer: 'nextcare', requirement: AuthRequirement.CONDITIONAL }),
    ]);
    const out = await service.lookup('Nextcare Ltd.', '74177');
    expect(out.policyId).toBe('pol-norm-74177');
  });
});

describe('WP-62 lookup — the five-value vocabulary', () => {
  it('returns UnableToDetermine, not NotRequired, for an unlisted service', async () => {
    /*
      The single most consequential assertion in this file. An empty policy table
      must never read as "no authorization needed" — that is the failure that
      submits an unauthorized claim. `found: false` is asserted alongside so the
      caller can distinguish "we looked and there is no rule" from "the rule says
      undetermined".
    */
    const { service } = harness([]);
    const out = await service.lookup('Daman', '95806');
    expect(out.requirement).toBe(AuthRequirement.UNABLE_TO_DETERMINE);
    expect(out.found).toBe(false);
    expect(out.requiredDocs).toEqual([]);
  });

  it('fails closed to UnableToDetermine when the database is unavailable', async () => {
    // Constructed with no client at all — the `@Optional()` path. An outage must
    // not degrade into a release.
    const out = await new PolicyLookupService().lookup('Daman', '74177');
    expect(out.requirement).toBe(AuthRequirement.UNABLE_TO_DETERMINE);
    expect(out.found).toBe(false);
  });

  it('keeps ManualVerification distinct from UnableToDetermine (WP-173)', async () => {
    /*
      Two values that a reader collapses and the workflow must not: this one says
      "the payer's own process is a phone call", and carries the contact to make
      it actionable. UnableToDetermine says "our policy table has a hole". The
      first is a correct terminal answer; the second is a seeding defect. Asserting
      the contact travels with it is what stops the distinction being cosmetic.
    */
    const { service } = harness([
      row({
        id: 'pol-mv',
        payer: '',
        requirement: AuthRequirement.MANUAL_VERIFICATION,
        manualVerificationContact: '+971-4-000-0000 / preauth@payer.example',
      }),
    ]);
    const out = await service.lookup(null, '74177');
    expect(out.requirement).toBe(AuthRequirement.MANUAL_VERIFICATION);
    expect(out.requirement).not.toBe(AuthRequirement.UNABLE_TO_DETERMINE);
    expect(out.manualVerificationContact).toContain('preauth@payer.example');
  });

  it('surfaces a Conditional clause verbatim, with its effect and citable ref', async () => {
    // "Verbatim" is the acceptance wording, and it matters: the clause is shown
    // to a human reviewer and quoted into the submission, so any normalisation
    // here would put words in the payer's mouth.
    const clause = 'Conservative therapy documented for at least 6 weeks prior to imaging';
    const { service } = harness([
      row({
        id: 'pol-cond',
        payer: '',
        serviceCode: '72148',
        requirement: AuthRequirement.CONDITIONAL,
        condition: clause,
        conditionEffect: 'REQUIRES',
        policyRef: 'PA-IMG-MRI-SPINE',
        requiredDocs: ['Physiotherapy notes', 'Prior X-ray report'],
      }),
    ]);

    const out = await service.lookup(null, '72148');

    expect(out.requirement).toBe(AuthRequirement.CONDITIONAL);
    expect(out.condition).toBe(clause);
    expect(out.conditionEffect).toBe('REQUIRES');
    expect(out.policyRef).toBe('PA-IMG-MRI-SPINE');
    expect(out.requiredDocs).toEqual(['Physiotherapy notes', 'Prior X-ray report']);
  });

  it('passes NotRequired through unchanged — the one value that releases', async () => {
    const { service } = harness([
      row({
        id: 'pol-opv',
        payer: '',
        serviceCode: '99213',
        requirement: AuthRequirement.NOT_REQUIRED,
        policyRef: 'DHA-OPV-01',
      }),
    ]);
    const out = await service.lookup(null, '99213');
    expect(out.requirement).toBe(AuthRequirement.NOT_REQUIRED);
    expect(out.policyRef).toBe('DHA-OPV-01');
  });

  it('tolerates a malformed requiredDocs column instead of throwing', async () => {
    // The column is Json, so nothing at the type level stops a seeding script
    // writing a string. Coercing to [] keeps a bad row from taking down the
    // whole assessment; the missing-docs gate then simply has nothing to add.
    const { service } = harness([
      row({ payer: '', requirement: AuthRequirement.REQUIRED, requiredDocs: 'MRI report' }),
    ]);
    const out = await service.lookup(null, '74177');
    expect(out.requiredDocs).toEqual([]);
  });
});

describe('WP-62 lookup — ambiguity is an error, not a coin toss', () => {
  it('refuses two active payer-specific rows for the same service', async () => {
    /*
      Two contradictory rows for one payer+service is a data defect, and picking
      either one silently would make the decision depend on row order — i.e.
      non-reproducible, which HLD §7 forbids for a recorded decision. Loud
      failure is the only safe reading.
    */
    const { service } = harness(
      [
        row({ id: 'a', payer: 'DAMAN', requirement: AuthRequirement.REQUIRED }),
        row({ id: 'b', payer: 'DAMAN', requirement: AuthRequirement.NOT_REQUIRED }),
      ],
      [{ payerCode: 'DAMAN', name: 'Daman' }],
    );
    await expect(service.lookup('Daman', '74177')).rejects.toThrow(/Multiple active policies/i);
  });

  it('refuses two active global defaults when no payer row exists', async () => {
    const { service } = harness([
      row({ id: 'a', payer: '', requirement: AuthRequirement.REQUIRED }),
      row({ id: 'b', payer: '', requirement: AuthRequirement.CONDITIONAL }),
    ]);
    await expect(service.lookup('Daman', '74177')).rejects.toThrow(/global fallback/i);
  });

  it('does not treat a duplicated global default as ambiguous once a payer row wins', async () => {
    // Precedence resolves first. A defect in rows that were never going to be
    // consulted must not block a determination that is unambiguous.
    const { service } = harness(
      [
        row({ id: 'g1', payer: '', requirement: AuthRequirement.REQUIRED }),
        row({ id: 'g2', payer: '', requirement: AuthRequirement.CONDITIONAL }),
        row({ id: 'd1', payer: 'DAMAN', requirement: AuthRequirement.REQUIRED }),
      ],
      [{ payerCode: 'DAMAN', name: 'Daman' }],
    );
    const out = await service.lookup('Daman', '74177');
    expect(out.policyId).toBe('d1');
  });
});

describe('WP-62 lookup — effective dating and status', () => {
  it('asks the database for ACTIVE rows effective on the as-of date', async () => {
    /*
      Asserted on the query rather than the result, deliberately. A stub cannot
      evaluate `effectiveFrom <= asOf` without reimplementing Postgres, and a
      test that reimplements the thing it verifies proves only that two copies of
      the same logic agree. What can be checked honestly is that the service
      *asks* for the right window — the open-ended null cases included, since a
      row with no end date is the common case and would be excluded by a naive
      range predicate.
    */
    const asOf = new Date('2026-03-01T00:00:00.000Z');
    const { service, lastWhere } = harness([DEFAULT_74177]);
    await service.lookup(null, '74177', asOf);

    const where = lastWhere()!;
    expect(where.status).toBe('ACTIVE');
    expect(where.deletedAt).toBeNull();
    expect(where.serviceCode).toBe('74177');
    expect(where.AND).toEqual([
      { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOf } }] },
      { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOf } }] },
    ]);
  });

  it('defaults the as-of date to now rather than to unbounded', async () => {
    const before = Date.now();
    const { service, lastWhere } = harness([DEFAULT_74177]);
    await service.lookup(null, '74177');
    const used = (lastWhere()!.AND as any[])[0].OR[1].effectiveFrom.lte as Date;
    expect(used.getTime()).toBeGreaterThanOrEqual(before);
    expect(used.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
