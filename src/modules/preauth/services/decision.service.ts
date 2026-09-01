import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { makeDomainEvent } from '../../../common/contracts/domain-events';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  PayerDecision,
  ReviewStatus,
  SubmissionStatus,
} from '../constants/preauth-enums';
import { canTransitionPayerDecision } from '../domain/submission-state';
import {
  ConflictingPreconditionError,
  MalformedIfMatchError,
  formatETag,
  isCasLoss,
  isStale,
  reconcilePrecondition,
  staleMessage,
} from '../domain/concurrency';
import { ReleaseGateService } from './release-gate.service';
import {
  mapActivityEndToExpiresAt,
  parsePriorAuthorizationXml,
} from './prior-authorization-xml.service';

/** Upper bound on the `topFactors` audit trail carried on one request row. */
const MAX_TOP_FACTORS = 20;

/**
 * Phase 5 — Ingest payer ClaimResponse decision; update auth + order release.
 */
@Injectable()
export class DecisionService {
  constructor(
    private readonly releaseGate: ReleaseGateService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async ingestFromXml(input: {
    tenantId: string;
    serviceOrderId: string;
    xml: string;
    actor?: string;
    ifMatch?: string;
  }) {
    const parsed = parsePriorAuthorizationXml(input.xml);
    const latestEnd = parsed.activities
      .map((a) => mapActivityEndToExpiresAt(a.end))
      .filter(Boolean)
      .sort()
      .pop();

    return this.ingest({
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
      payerDecision: parsed.overallDecision,
      authorizationNumber: parsed.authorizationNumber,
      expiresAt: latestEnd ?? null,
      priorRequestId: parsed.priorRequestId,
      activityDecisions: parsed.activities,
      actor: input.actor,
      ifMatch: input.ifMatch,
    });
  }

  async ingest(input: {
    tenantId: string;
    serviceOrderId: string;
    payerDecision: string;
    authorizationNumber?: string | null;
    fhirClaimresponseId?: string | null;
    expiresAt?: string | null;
    priorRequestId?: string | null;
    activityDecisions?: Array<Record<string, unknown>>;
    actor?: string;
    /**
     * `If-Match` validator, when the caller sent one. Optional — see
     * `domain/concurrency.ts` for why a live route does not gain a mandatory
     * header. The compare-and-swap below protects the row regardless.
     */
    ifMatch?: string;
  }) {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    const actor = input.actor ?? 'system';
    const decision = normalizePayerDecision(input.payerDecision);

    const auth = await this.prisma.db.authorizationRequest.findFirst({
      where: {
        serviceOrderId: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
    });
    if (!auth) throw new NotFoundException('AuthorizationRequest not found');

    const transition = canTransitionPayerDecision(auth.payerDecision, decision);
    if (!transition.ok) throw new UnprocessableEntityException(transition.reason);

    /*
      Optimistic concurrency. A decision ingest is the one transition that can
      arrive from two directions at once — a payer webhook and an operator pasting
      the same ClaimResponse — and `canTransitionPayerDecision` above is evaluated
      against what *this* caller read. Two ingests carrying different decisions
      both pass it, and without the version narrowing on the write one would
      overwrite the other with no error raised anywhere.
    */
    let expected: number | null;
    try {
      expected = reconcilePrecondition(input.ifMatch, null);
    } catch (err) {
      if (err instanceof MalformedIfMatchError || err instanceof ConflictingPreconditionError) {
        throw new UnprocessableEntityException(err.message);
      }
      throw err;
    }
    if (isStale(auth.version, expected)) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: staleMessage('Authorization request', auth.version, expected as number),
        currentVersion: auth.version,
      });
    }

    if (
      (decision === PayerDecision.APPROVED || decision === PayerDecision.PARTIAL) &&
      !input.authorizationNumber?.trim()
    ) {
      throw new UnprocessableEntityException(
        'authorizationNumber required for Approved/Partial decisions',
      );
    }

    const reviewStatus =
      decision === PayerDecision.APPROVED || decision === PayerDecision.PARTIAL
        ? ReviewStatus.APPROVED
        : decision === PayerDecision.DENIED
          ? ReviewStatus.REJECTED
          : decision === PayerDecision.MORE_INFO
            ? ReviewStatus.PENDING
            : auth.reviewStatus;

    const submissionStatus =
      decision === PayerDecision.MORE_INFO
        ? SubmissionStatus.MORE_INFO
        : auth.submissionStatus === SubmissionStatus.SUBMITTED
          ? SubmissionStatus.ACKNOWLEDGED
          : auth.submissionStatus;

    const event = makeDomainEvent(
      'preauth.decided',
      input.tenantId,
      {
        authorizationRequestId: auth.id,
        serviceOrderId: input.serviceOrderId,
        payerDecision: decision,
        authorizationNumber: input.authorizationNumber ?? null,
        expiresAt: input.expiresAt ?? null,
      },
    );

    let updated;
    try {
      updated = await this.prisma.withTenantTx(async (tx) => {
        const up = await tx.authorizationRequest.update({
          /*
            Narrowed by `version` as well as id: the check above is a
            time-of-check-to-time-of-use window, and this closes it. No row matches
            if another writer moved first, so Prisma raises P2025 and the outbox
            row rolls back with the update — a decision event is never published
            for a write that did not land.
          */
          where: { id: auth.id, version: auth.version },
          data: {
            payerDecision: decision,
            reviewStatus,
            submissionStatus,
            /*
              The validator must move when the state does. Previously a decision
              ingest changed `payerDecision` and `reviewStatus` without touching
              `version` or `e_tag`, so an If-Match client would keep matching the
              representation it read *before* the payer answered — a precondition
              that silently stopped being a precondition at the one moment it
              mattered most.
            */
            version: { increment: 1 },
            eTag: randomUUID(),
            fhirClaimresponseId: input.fhirClaimresponseId ?? auth.fhirClaimresponseId,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : auth.expiresAt,
            updatedBy: actor,
            topFactors: [
              ...((Array.isArray(auth.topFactors) ? auth.topFactors : []) as object[]),
              {
                key: 'payer_decision',
                detail: decision,
                authorizationNumber: input.authorizationNumber ?? null,
                priorRequestId: input.priorRequestId ?? null,
                activityDecisions: input.activityDecisions ?? null,
                transportFormat: input.activityDecisions?.length
                  ? 'PriorAuthorization'
                  : 'ClaimResponse',
              },
              /*
                Bounded, newest last — the C8 tail, same as `SubmissionService`.
                A resubmit → decision → resubmit cycle appends here every time, and
                this row is read on every assessment, so an unbounded Json column
                makes each retry permanently more expensive for every later read.
              */
            ].slice(-MAX_TOP_FACTORS) as object[],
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

        return up;
      });
    } catch (err) {
      /*
        P2025 on a version-narrowed update is a lost race, not a missing row: the
        row was read three statements ago. Reported as 409 so the caller re-reads
        and re-decides, rather than as the 404 a generic mapping would produce —
        which would tell an operator the case does not exist while another writer
        was in the middle of deciding it.
      */
      if (isCasLoss(err)) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          message: staleMessage('Authorization request', auth.version + 1, auth.version),
          authorizationRequestId: auth.id,
        });
      }
      throw err;
    }

    // Prisma schema stores auth number on ServiceOrder, not AuthorizationRequest
    await this.releaseGate.syncOrderFromAuth({
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
      requirement: auth.requirement,
      authorizationNumber: input.authorizationNumber,
      payerDecision: decision,
      actor,
    });

    return {
      authorizationRequestId: updated.id,
      payerDecision: updated.payerDecision,
      reviewStatus: updated.reviewStatus,
      submissionStatus: updated.submissionStatus,
      version: updated.version,
      /** Send this back as `If-Match` on the next transition. */
      eTag: formatETag(updated.version),
      priorRequestId: input.priorRequestId ?? null,
      activityDecisions: input.activityDecisions ?? null,
      event,
    };
  }
}

function normalizePayerDecision(raw: string): string {
  const map: Record<string, string> = {
    approved: PayerDecision.APPROVED,
    APPROVED: PayerDecision.APPROVED,
    Approved: PayerDecision.APPROVED,
    denied: PayerDecision.DENIED,
    DENIED: PayerDecision.DENIED,
    Denied: PayerDecision.DENIED,
    partial: PayerDecision.PARTIAL,
    PARTIAL: PayerDecision.PARTIAL,
    Partial: PayerDecision.PARTIAL,
    more_info: PayerDecision.MORE_INFO,
    MORE_INFO: PayerDecision.MORE_INFO,
    MoreInfo: PayerDecision.MORE_INFO,
    pending: PayerDecision.PENDING,
    PENDING: PayerDecision.PENDING,
    Pending: PayerDecision.PENDING,
  };
  return map[raw] ?? map[raw.replace(/_/g, '')] ?? raw;
}
