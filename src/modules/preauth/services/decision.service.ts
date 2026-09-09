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
      (decision === PayerDecision.APPROVED ||
        decision === PayerDecision.PARTIALLY_APPROVED) &&
      !input.authorizationNumber?.trim()
    ) {
      throw new UnprocessableEntityException(
        'authorizationNumber required for Approved/PartiallyApproved decisions',
      );
    }

    /*
      ── The payer does not get to rewrite what the human did ─────────────────
      This block previously set `reviewStatus` from the payer's answer: an
      approval overwrote it with `Approved`, a denial with `Rejected`. That is
      the status collapse LLD §3.3.4 exists to prevent, and it destroyed
      evidence rather than merely mislabelling it — once a payer denied, the
      record no longer showed whether a human had accepted the agent's
      recommendation or overridden it, which is the exact comparison the
      divergence loop (WP-112) and the Group N audit spine are built on. A
      reviewer who correctly approved a request the payer then denied would be
      recorded as having rejected it.

      The three axes are independent by design: `reviewStatus` is what the human
      did, `payerDecision` is what the payer returned, `submissionStatus` is
      where the packet is. A decision ingest is evidence about exactly one of
      them, and touches only that one plus the transport lifecycle.
    */
    const submissionStatus =
      auth.submissionStatus === SubmissionStatus.SUBMITTED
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

/**
 * Fold every form a payer decision arrives in onto the LLD §3.5 stored value.
 *
 * Three vocabularies legitimately reach this function and all three must keep
 * working, because a payer decision can arrive from an adapter, an operator, or
 * a replayed event written by an older deployment:
 *
 *   · the API wire form (§5.6 `PARTIAL`, `MORE_INFORMATION_REQUIRED`)
 *   · the LLD stored form (`PartiallyApproved`, `MoreInformationRequired`)
 *   · the pre-§3.5 form this module used to store (`Partial`, `MoreInfo`)
 *
 * Matching is case-insensitive on a separator-stripped key, so `MORE_INFO`,
 * `more-info` and `MoreInfo` all land on one value without enumerating the
 * cross-product. An unrecognised input is returned unchanged and is then
 * rejected by `canTransitionPayerDecision`, which is the right place for that
 * refusal: silently coercing an unknown payer verdict to `Pending` would report
 * an answer we never received.
 */
function normalizePayerDecision(raw: string): string {
  const key = raw.replace(/[_\-\s]/g, '').toLowerCase();
  const map: Record<string, string> = {
    pending: PayerDecision.PENDING,
    approved: PayerDecision.APPROVED,
    approve: PayerDecision.APPROVED,
    partial: PayerDecision.PARTIALLY_APPROVED,
    partiallyapproved: PayerDecision.PARTIALLY_APPROVED,
    denied: PayerDecision.DENIED,
    deny: PayerDecision.DENIED,
    moreinfo: PayerDecision.MORE_INFORMATION_REQUIRED,
    moreinformationrequired: PayerDecision.MORE_INFORMATION_REQUIRED,
  };
  return map[key] ?? raw;
}
