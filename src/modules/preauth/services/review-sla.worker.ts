import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  REVIEW_STATES_AWAITING_HUMAN,
  SubmissionStatus,
} from '../constants/preauth-enums';
import { PreauthReviewService } from './preauth-review.service';

const DEFAULT_INTERVAL_MS = 60_000;

/**
 * Periodic SLA breach scanner (IMPROVEMENTS #30).
 *
 * Human-in-the-loop is an interrupt on the state machine; without a worker the
 * breach metric only fires when someone polls GET …/review. This closes the loop
 * by persisting Escalated + outbox event so supervisors are notified even when
 * nobody is looking at the queue.
 *
 * Background ticks have no HTTP TenantContextMiddleware, so each tenant is
 * processed inside `runWithTenant` (same pattern as PreauthActivityWorker /
 * OutboxPublisherService). Candidate tenants are discovered via the unscoped
 * `raw` client.
 */
@Injectable()
export class ReviewSlaWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReviewSlaWorker.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    private readonly reviews?: PreauthReviewService,
  ) {}

  onModuleInit(): void {
    if (process.env.PREAUTH_SLA_WORKER_ENABLED === 'false') return;
    if (!this.prisma?.enabled || !this.reviews) return;

    const intervalMs = Number(process.env.PREAUTH_SLA_WORKER_INTERVAL_MS) ||
      DEFAULT_INTERVAL_MS;

    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        this.logger.error(
          `SLA worker tick failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, intervalMs);

    this.logger.log(`Review SLA worker started (interval ${intervalMs}ms)`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<{ scanned: number; escalated: number; skipped: number }> {
    if (!this.reviews || !this.prisma?.enabled) {
      return { scanned: 0, escalated: 0, skipped: 0 };
    }

    const tenants = await this.prisma.raw.authorizationRequest.findMany({
      where: {
        deletedAt: null,
        reviewStatus: { in: [...REVIEW_STATES_AWAITING_HUMAN] },
        submissionStatus: { not: SubmissionStatus.SUBMITTED },
      },
      select: { tenantId: true },
      distinct: ['tenantId'],
      take: 50,
    });

    let scanned = 0;
    let escalated = 0;
    let skipped = 0;

    for (const { tenantId } of tenants) {
      const result = await this.prisma.runWithTenant(
        { tenantId, role: 'service' },
        () => this.reviews!.processSlaEscalations({ tenantId }),
      );
      scanned += result.scanned;
      escalated += result.escalated;
      skipped += result.skipped;
    }

    if (escalated > 0) {
      this.logger.log(
        `SLA worker escalated ${escalated} of ${scanned} pending reviews`,
      );
    }
    return { scanned, escalated, skipped };
  }
}
