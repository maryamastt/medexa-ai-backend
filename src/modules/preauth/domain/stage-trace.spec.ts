import {
  redact,
  StageTrace,
  STAGE_PAYLOAD_BUDGET,
  TRACE_BUDGET,
} from './stage-trace';

describe('stage trace — the de-identification boundary', () => {
  it('drops an Emirates ID wherever it appears in a value', () => {
    // The boundary is the whole point of the pipeline. A trace that carried an
    // identifier into a JSON column would defeat it silently, so this is
    // checked on values and not only on key names.
    expect(redact({ note: 'patient 784-1990-0000001-9 attended' })).toEqual({
      note: '[redacted]',
    });
    expect(redact({ token: '784199000000019' })).toEqual({ token: '[redacted]' });
  });

  it('drops identifier-shaped keys whatever they contain', () => {
    const out = redact({
      emiratesId: 'anything',
      patient_name: 'anything',
      memberId: 'anything',
      dateOfBirth: '1990-01-01',
      procedureCode: '74177',
    }) as Record<string, unknown>;

    expect(out.emiratesId).toBe('[redacted]');
    expect(out.patient_name).toBe('[redacted]');
    expect(out.memberId).toBe('[redacted]');
    expect(out.dateOfBirth).toBe('[redacted]');
    // Clinical and coding context is exactly what the trace is *for*.
    expect(out.procedureCode).toBe('74177');
  });

  it('reaches identifiers nested inside objects and arrays', () => {
    const out = redact({
      visit: { patient: { emiratesId: '784-1990-0000001-9' } },
      notes: ['clean', 'id 784-1990-0000001-9'],
    }) as any;
    expect(out.visit.patient.emiratesId).toBe('[redacted]');
    expect(out.notes[1]).toBe('[redacted]');
    expect(out.notes[0]).toBe('clean');
  });

  it('keeps the clinical facts a determination is actually made from', () => {
    const out = redact({
      conservative_care_weeks: 9,
      red_flags_present: false,
      diagnosis_codes: ['M54.5'],
      payer: 'DAMAN',
    });
    expect(out).toEqual({
      conservative_care_weeks: 9,
      red_flags_present: false,
      diagnosis_codes: ['M54.5'],
      payer: 'DAMAN',
    });
  });

  it('redacts on the way in, so a recorded payload cannot carry an identifier', () => {
    // The guard must sit on the only path into the trace, not beside it.
    const trace = new StageTrace();
    trace.record('02', 'De-identification', 'PASS', {
      emiratesId: '784-1990-0000001-9',
      procedureCode: '72148',
    });
    const [rec] = trace.toJSON();
    expect(rec.payload!.emiratesId).toBe('[redacted]');
    expect(rec.payload!.procedureCode).toBe('72148');
  });
});

describe('stage trace — budgets', () => {
  it('caps an oversized stage payload and says so', () => {
    const trace = new StageTrace();
    trace.record('06', 'Retrieval', 'PASS', {
      keep: 'small',
      huge: 'x'.repeat(STAGE_PAYLOAD_BUDGET * 2),
    });
    const [rec] = trace.toJSON();
    expect(rec.truncated).toBe(true);
    // The small field survives; the oversized one is dropped by name.
    expect(rec.payload!.keep).toBe('small');
    expect(rec.payload!.huge).toBeUndefined();
    expect(String(rec.payload!._truncated)).toContain('omitted');
  });

  it('never silently drops — truncation is always marked', () => {
    const trace = new StageTrace();
    for (let i = 0; i < 40; i += 1) {
      trace.record(String(i).padStart(2, '0'), `Stage ${i}`, 'PASS', {
        blob: 'y'.repeat(3_000),
      });
    }
    const out = trace.toJSON();
    const omitted = out.filter((r) => r.truncated);
    // Something had to give at 40 × ~3KB against a 64KB budget; what matters is
    // that every dropped payload left a record saying it was dropped.
    expect(omitted.length).toBeGreaterThan(0);
    for (const rec of omitted) {
      expect(rec.reason ?? String(rec.payload?._truncated)).toBeTruthy();
    }
    expect(Buffer.byteLength(JSON.stringify(out), 'utf8')).toBeLessThan(
      TRACE_BUDGET * 1.2,
    );
  });
});

describe('stage trace — shape', () => {
  it('requires a reason on a skipped stage', () => {
    const trace = new StageTrace();
    trace.skip('07', 'Narrative + Grounding Gate', 'no model configured');
    const [rec] = trace.toJSON();
    expect(rec.status).toBe('SKIPPED');
    expect(rec.reason).toBe('no model configured');
    expect(rec.payload).toBeUndefined();
  });

  it('records stages in order with timings', () => {
    const trace = new StageTrace();
    trace.record('01', 'Tenant Boundary', 'PASS');
    trace.record('03', 'Authorization Lookup', 'PASS');
    const out = trace.toJSON();
    expect(out.map((r) => r.stage)).toEqual(['01', '03']);
    for (const rec of out) {
      expect(typeof rec.durationMs).toBe('number');
      expect(rec.durationMs).toBeGreaterThanOrEqual(0);
      expect(Date.parse(rec.startedAt)).not.toBeNaN();
    }
  });
});
