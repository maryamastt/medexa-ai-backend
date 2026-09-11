import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Principal } from '../../../common/auth/principal';
import {
  makeDomainEvent,
  type PreauthReviewSlaBreachedPayload,
} from '../../../common/contracts/domain-events';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  REVIEW_STATES_AWAITING_HUMAN,
  ReviewStatus,
  SubmissionStatus,
} from '../constants/preauth-enums';
import {
  PREAUTH_SLA_SYSTEM_ACTOR_ID,
  SLA_ESCALATION_RATIONALE,
} from '../constants/preauth-system';
import { ReviewAction, type ReviewDecisionDto } from '../dto/review.dto';
import { computeReviewSla, reviewSlaForStatus } from '../domain/review-sla';
import { PreauthMetricsService } from './preauth-metrics.service';
import { canSubmitPacket } from '../domain/submission-state';
import {
  ConflictingPreconditionError,
  MalformedIfMatchError,
  formatETag,
  isCasLoss,
  isStale,
  reconcilePrecondition,
  staleMessage,
} from '../domain/concurrency';

/**
 * WP-69 human-in-the-loop review — finding C4.
 *
 * ── What was wrong ─────────────────────────────────────────────────────────
 * HITL was a boolean in the submit request body (`hitlConfirmed`). The caller
 * asserting its own approval is not a control: any client that could submit
 * could also claim to have been reviewed, and nothing durable recorded *who*
 * approved *what*. HLD §7 requires the decision record to carry override
 * status; a request-scoped boolean cannot.
 *
 * ── The shape now ──────────────────────────────────────────────────────────
 * Approval is a separate, separately-scoped state transition that writes a
 * `preauth_review` row. `SubmissionService` reads that row
 * (`hasPreauthReview: auth.preauthReviews.length > 0`); it cannot be told the
 * answer by its caller. The two authorities are distinct scopes:
 * `preauth:approve` to review, `preauth:submit` to send — so no single
 * credential both consents and acts.
 *
 * ── Why the write is a transaction ─────────────────────────────────────────
 * The review row and the authorization request's `reviewStatus` / `version` are
 * one fact. A crash between them would leave either an approval nobody can see
 * or a case marked Approved with no evidence of who approved it. Both are audit
 * failures, so the pair is atomic.
 */
@Injectable()
export class PreauthReviewService {
  private readonly logger = new Logger(PreauthReviewService.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly metrics?: PreauthMetricsService,
  ) {}

  private requireDb(): PrismaService {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    return this.prisma;
  }

  /**
   * Run a transaction whose write is narrowed by `version`, translating the lost
   * race into a 409.
   *
   * Separated from the body of `recordReview` because the translation is the
   * subtle part: `P2025` normally means "not found", and a global filter would
   * report this as a 404 — telling the caller the case does not exist when in
   * fact someone else just decided it. It is only readable as a concurrency loss
   * because the row's existence was established by the read immediately before
   * and the write was deliberately narrowed.
   */
  private async casTx<T>(
    authId: string,
    version: number,
    work: (tx: any) => Promise<T>,
  ): Promise<T> {
    const db = this.requireDb();
    try {
      return await db.withTenantTx(work);
    } catch (err) {
      if (isCasLoss(err)) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: staleMessage('Assessment', version + 1, version),
          currentVersion: null,
          authorizationRequestId: authId,
        });
      }
      throw err;
    }
  }

  /**
   * Record a reviewer's decision.
   *
   * Approval does not release the order. It removes exactly one of the gates in
   * `canSubmitPacket`; missing documents and submission status still hold. That
   * is the blocked-by-default posture the SOW requires — a human saying yes
   * cannot conjure a document that is not there.
   */
  async recordReview(
    principal: Principal,
    serviceOrderId: string,
    dto: ReviewDecisionDto,
    /**
     * The HTTP `If-Match` validator, when the caller sent one.
     *
     * Optional, and reconciled with the body's older `expectedVersion` field so
     * both forms keep working — see `domain/concurrency.ts` for why the header is
     * not made mandatory on a route that is already live.
     */
    ifMatch?: string,
  ) {
    const db = this.requireDb();
    const tenantId = principal.tenantId;

    /*
      `preauth_review.actor_id` is a uuid column. Rejecting a non-uuid subject
      here produces a clear 403 instead of a driver-level 500, and it means an
      unprovisioned machine identity cannot be recorded as a human reviewer.
    */
    const actorId = principal.userId ?? principal.subject;
    if (!isUuid(actorId)) {
      throw new ForbiddenException(
        'Review requires a provisioned user identity; this principal has no user id',
      );
    }

    if (dto.action === ReviewAction.OVERRIDE && !dto.resolutionCategory) {
      /*
        An override without a resolution category is a lost training signal: the
        L3 divergence loop learns from *why* a human disagreed, not merely that
        they did. Refusing the write is cheaper than accumulating unlabelled
        divergences that can never be turned into a rule proposal.
      */
      throw new BadRequestException(
        'resolutionCategory is required when action is Override',
      );
    }

    const auth = await db.db.authorizationRequest.findFirst({
      where: { serviceOrderId, tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        documentRequirements: { where: { deletedAt: null } },
      },
    });
    if (!auth) {
      throw new NotFoundException(
        `No assessment for order ${serviceOrderId} — run assess before review`,
      );
    }

    /*
      Optimistic concurrency (API Spec If-Match / ETag). Two reviewers with the
      same case open must not both approve: the second one is approving text and
      layer results they never saw. Version is compared, not the row's mtime,
      because a re-assessment bumps it deliberately.

      The stated precondition is only half of it — this check is a
      time-of-check-to-time-of-use window on its own, so the write below narrows
      by `version` as well. Two callers who each pass this check still cannot
      both land.
    */
    let expected: number | null;
    try {
      expected = reconcilePrecondition(ifMatch, dto.expectedVersion);
    } catch (err) {
      if (err instanceof MalformedIfMatchError || err instanceof ConflictingPreconditionError) {
        throw new UnprocessableEntityException(err.message);
      }
      throw err;
    }
    if (isStale(auth.version, expected)) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: staleMessage('Assessment', auth.version, expected as number),
        currentVersion: auth.version,
      });
    }

    if (auth.submissionStatus === SubmissionStatus.SUBMITTED) {
      // Reviewing something already sent to the payer cannot change it; the
      // correct instrument after submission is a decision ingest or an appeal.
      throw new UnprocessableEntityException(
        'Order already submitted — review cannot be recorded after submission',
      );
    }

    const nextReviewStatus = REVIEW_STATUS_FOR[dto.action];

    const [review, updated] = await this.casTx(auth.id, auth.version, async (tx) => {
      const created = await tx.preauthReview.create({
        data: {
          tenantId,
          authorizationRequestId: auth.id,
          actorId,
          decision: dto.action,
          rationale: composeRationale(dto),
          taskToken: dto.taskToken ?? null,
        },
      });
      const bumped = await tx.authorizationRequest.update({
        /*
          Narrowed by `version`, not by id alone: this is the half of optimistic
          concurrency the client cannot supply. If another writer bumped the row
          between the read above and here, no row matches, Prisma raises P2025 and
          the transaction rolls the review row back with it — rather than
          recording a review against state that has already changed.
        */
        where: { id: auth.id, version: auth.version },
        data: {
          reviewStatus: nextReviewStatus,
          version: { increment: 1 },
          /*
            A fresh ETag on every state change. `@default(uuid())` fires on
            insert only, so without this an If-Match client would keep matching a
            stale representation after the review landed.
          */
          eTag: randomUUID(),
          updatedBy: actorId,
        },
      });
      return [created, bumped] as const;
    });

    this.logger.log(
      `preauth review ${dto.action} recorded for order ${serviceOrderId} by ${actorId} (v${updated.version})`,
    );

    this.metrics?.record({
      name: 'preauth_review_total',
      tenantId,
      dimensions: { action: dto.action, reviewStatus: updated.reviewStatus },
    });

    const missingDocCount = auth.documentRequirements.filter(
      (d) => d.state !== 'Provided',
    ).length;

    return {
      reviewId: review.id,
      serviceOrderId,
      authorizationRequestId: auth.id,
      action: dto.action,
      reviewStatus: updated.reviewStatus,
      version: updated.version,
      /*
        The validator to send back as `If-Match` on the next transition. Returned
        rather than left for the client to construct, so there is one authority on
        the token's shape.
      */
      eTag: formatETag(updated.version),
      reviewedAt: review.reviewedAt.toISOString(),
      /*
        Returned so the caller learns immediately that approval alone did not
        open the gate — rather than discovering it on a failed submit.
      */
      submitGate: canSubmitPacket({
        submissionStatus: updated.submissionStatus,
        reviewStatus: updated.reviewStatus,
        missingDocCount,
        hasPreauthReview: dto.action === ReviewAction.APPROVE,
      }),
    };
  }

  /**
   * Current review state plus the outstanding submit gates.
   *
   * Read-only, and deliberately reports *why* submission is blocked rather than
   * a bare boolean: the reviewer's next action is only actionable if they can
   * see which gate is closed.
   */
  async reviewState(tenantId: string, serviceOrderId: string) {
    const db = this.requireDb();
    if (!tenantId) throw new BadRequestException('tenant context required');

    const auth = await db.db.authorizationRequest.findFirst({
      where: { serviceOrderId, tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        documentRequirements: { where: { deletedAt: null } },
        // Total order on a paged read (finding H7): never a bare take on an
        // unordered set.
        preauthReviews: { orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }] },
      },
    });
    if (!auth) {
      throw new NotFoundException(
        `No assessment for order ${serviceOrderId} — run assess first`,
      );
    }

    const missingDocs = auth.documentRequirements.filter(
      (d) => d.state !== 'Provided',
    );
    const approvals = auth.preauthReviews.filter(
      (r) => r.decision === ReviewAction.APPROVE,
    );

    const sla = reviewSlaForStatus({
      reviewStatus: auth.reviewStatus,
      startedAt: auth.createdAt,
    });
    if (sla?.breached) {
      this.metrics?.record({
        name: 'preauth_review_sla_breach',
        tenantId,
        dimensions: { serviceOrderId },
      });
    }

    return {
      serviceOrderId,
      authorizationRequestId: auth.id,
      version: auth.version,
      requirement: auth.requirement,
      reviewStatus: auth.reviewStatus,
      submissionStatus: auth.submissionStatus,
      decisionCode: auth.decisionCode,
      approved: approvals.length > 0,
      sla,
      /** Full history — HLD §7 wants override status, not just the last word. */
      reviews: auth.preauthReviews.map((r) => ({
        id: r.id,
        action: r.decision,
        actorId: r.actorId,
        rationale: r.rationale,
        reviewedAt: r.reviewedAt.toISOString(),
      })),
      missingDocuments: missingDocs.map((d) => ({
        label: d.label,
        kind: d.kind,
        state: d.state,
      })),
      submitGate: canSubmitPacket({
        submissionStatus: auth.submissionStatus,
        reviewStatus: auth.reviewStatus,
        missingDocCount: missingDocs.length,
        hasPreauthReview: approvals.length > 0,
      }),
    };
  }

  /**
   * Scan pending reviews and auto-escalate on SLA breach (IMPROVEMENTS #30).
   *
   * Idempotent: already-escalated rows and rows with a prior system escalation
   * are skipped. Emits `preauth.review.sla_breached` through the outbox so SFN
   * waitForTaskToken gates can interrupt without polling reviewState.
   */
  async processSlaEscalations(input?: { now?: Date; tenantId?: string }): Promise<{
    scanned: number;
    escalated: number;
    skipped: number;
  }> {
    const db = this.requireDb();
    const now = input?.now ?? new Date();

    const rows = await db.db.authorizationRequest.findMany({
      where: {
        deletedAt: null,
        reviewStatus: { in: [...REVIEW_STATES_AWAITING_HUMAN] },
        submissionStatus: { not: SubmissionStatus.SUBMITTED },
        ...(input?.tenantId ? { tenantId: input.tenantId } : {}),
      },
      include: {
        preauthReviews: {
          where: { actorId: PREAUTH_SLA_SYSTEM_ACTOR_ID },
          take: 1,
        },
        serviceOrder: { select: { id: true } },
      },
      take: 200,
      orderBy: { createdAt: 'asc' },
    });

    let escalated = 0;
    let skipped = 0;

    for (const auth of rows) {
      const sla = reviewSlaForStatus({
        reviewStatus: auth.reviewStatus,
        startedAt: auth.createdAt,
        now,
      });
      if (!sla?.breached) {
        skipped += 1;
        continue;
      }
      if (
        auth.reviewStatus === ReviewStatus.ESCALATED ||
        auth.preauthReviews.length > 0
      ) {
        skipped += 1;
        continue;
      }

      const didEscalate = await this.escalateOnSlaBreach({
        tenantId: auth.tenantId,
        authorizationRequestId: auth.id,
        serviceOrderId: auth.serviceOrderId ?? '',
        version: auth.version,
        reviewStatus: auth.reviewStatus,
        dueAt: sla.dueAt,
        now,
      });
      if (didEscalate) escalated += 1;
      else skipped += 1;
    }

    return { scanned: rows.length, escalated, skipped };
  }

  /**
   * Persist SLA escalation atomically with outbox notification.
   * Returns false when another writer won the version race.
   */
  async escalateOnSlaBreach(input: {
    tenantId: string;
    authorizationRequestId: string;
    serviceOrderId: string;
    version: number;
    reviewStatus: string;
    dueAt: string;
    now: Date;
  }): Promise<boolean> {
    const db = this.requireDb();
    const minutesOverdue = Math.ceil(
      (input.now.getTime() - new Date(input.dueAt).getTime()) / 60_000,
    );

    const event = makeDomainEvent<PreauthReviewSlaBreachedPayload>(
      'preauth.review.sla_breached',
      input.tenantId,
      {
        authorizationRequestId: input.authorizationRequestId,
        serviceOrderId: input.serviceOrderId,
        reviewStatus: input.reviewStatus,
        dueAt: input.dueAt,
        minutesOverdue: Math.max(0, minutesOverdue),
        escalatedTo: ReviewStatus.ESCALATED,
      },
    );

    try {
      await this.casTx(input.authorizationRequestId, input.version, async (tx) => {
        await tx.preauthReview.create({
          data: {
            tenantId: input.tenantId,
            authorizationRequestId: input.authorizationRequestId,
            actorId: PREAUTH_SLA_SYSTEM_ACTOR_ID,
            decision: ReviewAction.ESCALATE,
            rationale: SLA_ESCALATION_RATIONALE,
          },
        });
        await tx.authorizationRequest.update({
          where: { id: input.authorizationRequestId, version: input.version },
          data: {
            reviewStatus: ReviewStatus.ESCALATED,
            version: { increment: 1 },
            eTag: randomUUID(),
            updatedBy: PREAUTH_SLA_SYSTEM_ACTOR_ID,
          },
        });
        await (tx as any).outboxEvent.create({
          data: {
            tenantId: input.tenantId,
            topic: event.name,
            payload: event as any,
            published: false,
          },
        });
      });
    } catch (err) {
      if (isCasLoss(err)) return false;
      throw err;
    }

    this.logger.warn(
      `SLA breach auto-escalation for order ${input.serviceOrderId} ` +
        `(auth ${input.authorizationRequestId}, ${minutesOverdue}m overdue)`,
    );
    this.metrics?.record({
      name: 'preauth_review_sla_breach',
      tenantId: input.tenantId,
      dimensions: {
        serviceOrderId: input.serviceOrderId,
        autoEscalated: 'true',
        source: 'worker',
      },
    });

    return true;
  }
}

/**
 * Closed action → status map. A `Record` over the enum rather than a switch, so
 * adding a `ReviewAction` without deciding its resulting status is a compile
 * error instead of a silent fallthrough.
 */
/**
 * Reviewer action → LLD §3.5 `ReviewStatus`.
 *
 * ── The collapse this table used to encode ─────────────────────────────────
 * `APPROVE` and `OVERRIDE` both mapped to `Approved`. Two different things a
 * human can do — accept the agent's recommendation, or replace it — were stored
 * as the same fact, so nothing downstream could tell them apart.
 *
 * That is not a labelling nicety. SOW Group N names six contract dimensions
 * that are "never collapsed", the first two being *what the AI recommended* and
 * *what the human did*; WP-133 gives Override its own status (`Changed`) and its
 * own mandatory resolution category precisely so the divergence loop (WP-112)
 * can mine disagreements into L3 learned rules. An override recorded as an
 * approval is a disagreement that never happened: the agent's accuracy is
 * overstated, the graduation gate (WP-163, assist ≥ 88% / autonomous ≥ 96%)
 * measures against a corrupted denominator, and the rule that should have been
 * learned never is.
 *
 * `REJECT` folds onto `Changed` for the same reason it has no §3.5 value of its
 * own: a reviewer refusing the recommendation *is* replacing it. The
 * distinction that matters is carried by the resolution category, not by a
 * fourth status.
 */
const REVIEW_STATUS_FOR: Record<ReviewAction, ReviewStatus> = {
  [ReviewAction.APPROVE]: ReviewStatus.ACCEPTED,
  [ReviewAction.OVERRIDE]: ReviewStatus.CHANGED,
  [ReviewAction.REJECT]: ReviewStatus.CHANGED,
  [ReviewAction.ESCALATE]: ReviewStatus.ESCALATED,
};

/**
 * The resolution category is kept machine-readable at the front of the
 * rationale so the divergence loop can parse it without a schema migration,
 * while the free-text note stays human-readable behind it.
 */
function composeRationale(dto: ReviewDecisionDto): string | null {
  const parts = [
    dto.resolutionCategory ? `[${dto.resolutionCategory}]` : '',
    dto.note?.trim() ?? '',
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
