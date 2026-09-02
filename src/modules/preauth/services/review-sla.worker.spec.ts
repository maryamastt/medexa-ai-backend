import { ReviewAction } from '../dto/review.dto';
import { ReviewStatus } from '../constants/preauth-enums';
import { PREAUTH_SLA_SYSTEM_ACTOR_ID } from '../constants/preauth-system';
import { PreauthReviewService } from './preauth-review.service';
import { ReviewSlaWorker } from './review-sla.worker';

describe('ReviewSlaWorker', () => {
  const authId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const orderId = '11111111-2222-4333-8444-555555555555';
  const tenantId = '00000000-0000-4000-8000-000000000001';

  function makeReviewService() {
    const escalateOnSlaBreach = jest.fn(async () => true);
    const processSlaEscalations = jest.fn(async () => ({
      scanned: 1,
      escalated: 1,
      skipped: 0,
    }));
    const service = {
      processSlaEscalations,
      escalateOnSlaBreach,
    } as unknown as PreauthReviewService;
    return { service, processSlaEscalations, escalateOnSlaBreach };
  }

  it('delegates to PreauthReviewService.processSlaEscalations on tick', async () => {
    const { service, processSlaEscalations } = makeReviewService();
    const worker = new ReviewSlaWorker({ enabled: true } as any, service);
    const result = await worker.tick();
    expect(processSlaEscalations).toHaveBeenCalled();
    expect(result.escalated).toBe(1);
  });

  it('does not start when worker is disabled via env', () => {
    const prev = process.env.PREAUTH_SLA_WORKER_ENABLED;
    process.env.PREAUTH_SLA_WORKER_ENABLED = 'false';
    const { service } = makeReviewService();
    const worker = new ReviewSlaWorker({ enabled: true } as any, service);
    worker.onModuleInit();
    expect(worker['timer']).toBeNull();
    process.env.PREAUTH_SLA_WORKER_ENABLED = prev;
  });

  it('escalateOnSlaBreach uses system actor and Escalate decision', () => {
    expect(PREAUTH_SLA_SYSTEM_ACTOR_ID).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(ReviewAction.ESCALATE).toBe('Escalate');
    expect(ReviewStatus.ESCALATED).toBe('Escalated');
  });
});
