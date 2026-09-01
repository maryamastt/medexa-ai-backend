import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { PreauthReviewService } from './preauth-review.service';

const DEFAULT_INTERVAL_MS = 60_000;

/**
 * Periodic SLA breach scanner (IMPROVEMENTS #30).
 *
 * Human-in-the-loop is an interrupt on the state machine; without a worker the
 * breach metric only fires when someone polls GET …/review. This closes the loop
 * by persisting Escalated + outbox event so supervisors are notified even when
 * nobody is looking at the queue.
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
    if (!this.reviews) {
      return { scanned: 0, escalated: 0, skipped: 0 };
    }
    const result = await this.reviews.processSlaEscalations();
    if (result.escalated > 0) {
      this.logger.log(
        `SLA worker escalated ${result.escalated} of ${result.scanned} pending reviews`,
      );
    }
    return result;
  }
}
