import { DictCpt } from '@prisma/client';
import { validatePerformedOrdersForSignature } from './performed-time-based-signature.validator';
import { TimeBasedCptService } from '../../service-orders/services/time-based-cpt.service';

const timeBasedCpt = new TimeBasedCptService();

function cpt(overrides: Partial<DictCpt> = {}): DictCpt {
  return {
    code: '99213',
    description: 'Office visit',
    active: true,
    groupName: null,
    isTimeBased: true,
    timeMinimumMinutes: 15,
    timeUnitMinutes: 15,
    ...overrides,
  } as DictCpt;
}

function order(overrides: Partial<{
  measuredMinutes: number | null;
  units: number | null;
  cptCode: DictCpt;
}>) {
  return {
    code: '99213',
    performedAt: new Date(),
    startedAt: new Date('2026-09-01T10:00:00.000Z'),
    endedAt: new Date('2026-09-01T10:30:00.000Z'),
    measuredMinutes: 30,
    units: 2,
    cptCode: cpt(overrides.cptCode ? { ...overrides.cptCode } : undefined),
    ...overrides,
  };
}

describe('validatePerformedOrdersForSignature (WP-171)', () => {
  it('blocks signature when measuredMinutes is one below CPT minimum', () => {
    const result = validatePerformedOrdersForSignature(
      [order({ measuredMinutes: 14, units: null })],
      timeBasedCpt,
    );
    expect(result.valid).toBe(false);
    expect(result.blockingReasons.join(' ')).toMatch(/below CPT minimum/i);
  });

  it('allows signature at exactly the CPT minimum with valid units', () => {
    const result = validatePerformedOrdersForSignature(
      [order({ measuredMinutes: 15, units: 1 })],
      timeBasedCpt,
    );
    expect(result.valid).toBe(true);
    expect(result.blockingReasons).toHaveLength(0);
  });

  it('allows signature above the CPT minimum', () => {
    const result = validatePerformedOrdersForSignature(
      [order({ measuredMinutes: 30, units: 2 })],
      timeBasedCpt,
    );
    expect(result.valid).toBe(true);
  });

  it('fails closed when DictCpt timing metadata is missing', () => {
    const result = validatePerformedOrdersForSignature(
      [
        order({
          cptCode: cpt({
            isTimeBased: true,
            timeMinimumMinutes: null,
            timeUnitMinutes: null,
          }),
        }),
      ],
      timeBasedCpt,
    );
    expect(result.valid).toBe(false);
    expect(result.blockingReasons.join(' ')).toMatch(/time-based but lacks/i);
  });

  it('does not treat below-minimum spans with null units as signature-ready', () => {
    const result = validatePerformedOrdersForSignature(
      [order({ measuredMinutes: 10, units: null })],
      timeBasedCpt,
    );
    expect(result.valid).toBe(false);
    expect(result.blockingReasons.join(' ')).not.toMatch(/billable but units are missing/i);
  });
});
