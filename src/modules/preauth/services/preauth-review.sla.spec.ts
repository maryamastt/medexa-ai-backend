import { ReviewStatus } from '../constants/preauth-enums';
import { computeReviewSla } from '../domain/review-sla';
import { PreauthReviewService } from './preauth-review.service';

describe('PreauthReviewService SLA escalation', () => {
  it('computeReviewSla marks breach after due time', () => {
    const startedAt = new Date('2026-08-24T10:00:00.000Z');
    const sla = computeReviewSla({
      startedAt,
      now: new Date('2026-08-24T15:00:00.000Z'),
      slaMinutes: 240,
    });
    expect(sla.breached).toBe(true);
    expect(ReviewStatus.ESCALATED).toBe('Escalated');
  });

  it('processSlaEscalations is defined on service', () => {
    expect(typeof PreauthReviewService.prototype.processSlaEscalations).toBe(
      'function',
    );
  });
});
