import { PreauthMetricsService } from './preauth-metrics.service';

describe('PreauthMetricsService', () => {
  it('records domain counters in memory and structured logs', () => {
    const metrics = new PreauthMetricsService();
    metrics.record({
      name: 'preauth_assess_total',
      tenantId: '00000000-0000-4000-8000-000000000001',
      dimensions: { requirement: 'Required', recommendation: 'Ready' },
    });
    metrics.record({
      name: 'preauth_assess_total',
      tenantId: '00000000-0000-4000-8000-000000000001',
      dimensions: { requirement: 'Required', recommendation: 'Ready' },
    });

    const snap = metrics.snapshot();
    expect(snap['preauth_assess_total|recommendation=Ready,requirement=Required']).toBe(2);
  });
});
