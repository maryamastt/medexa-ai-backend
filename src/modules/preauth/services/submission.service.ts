import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  makeDomainEvent,
} from '../../../common/contracts/domain-events';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { S3ClientService } from '../../../infrastructure/storage/s3.client';
import { uploadTransaction } from '../../claim-submission/services/edch-transport';
import {
  PayerDecision,
  SubmissionStatus,
} from '../constants/preauth-enums';
import {
  canSubmitPacket,
  canTransitionSubmission,
} from '../domain/submission-state';
import { FhirPacketService } from './fhir-packet.service';
import { PriorRequestXmlService } from './prior-request-xml.service';
import { ReviewAction } from '../dto/review.dto';
import { PreauthMetricsService } from './preauth-metrics.service';

/** Upper bound on the `topFactors` audit trail carried on one request row. */
const MAX_TOP_FACTORS = 20;

/**
 * Phase 4 — validate FHIR, build the official DHA PriorRequest XML, upload, then
 * transition submission status.
 *
 * Human approval is read from the persisted `preauth_review` row (finding C4);
 * it is never supplied by the caller. Dual artefact: FHIR Claim (internal,
 * WP-41) plus PriorRequest XML (DHA eAuthorization transport).
 */
@Injectable()
export class SubmissionService {
  constructor(
    private readonly fhirPacket: FhirPacketService,
    private readonly priorRequestXml: PriorRequestXmlService,
    private readonly s3: S3ClientService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly metrics?: PreauthMetricsService,
  ) {}

  async submit(input: {
    tenantId: string;
    serviceOrderId: string;
    actor?: string;
  }) {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    const actor = input.actor ?? 'system';
    const auth = await this.prisma.db.authorizationRequest.findFirst({
      where: {
        serviceOrderId: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      include: {
        documentRequirements: { where: { deletedAt: null } },
        /*
          Newest first, with `id` as a tiebreaker so the order is total even when
          two reviews land in the same millisecond (finding H7). The *latest*
          review is what governs — an approval followed by an escalation must not
          still count as consent.
        */
        preauthReviews: { orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }] },
      },
    });
    if (!auth) throw new NotFoundException('AuthorizationRequest not found — assess first');

    const missingDocCount = auth.documentRequirements.filter(
      (d) => d.state !== 'Provided',
    ).length;

    /*
      Finding C4 tail: `preauthReviews.length > 0` was the wrong predicate. Any
      review row satisfied it — including a Reject and an Escalate. A reviewer
      refusing the case therefore *unlocked* the human-approval gate, which is
      the exact inverse of the intended control. Consent is the latest review
      being an approval, not the mere existence of a review.
    */
    const latestReview = auth.preauthReviews[0];
    const hasPreauthReview =
      latestReview !== undefined &&
      (latestReview.decision === ReviewAction.APPROVE ||
        latestReview.decision === ReviewAction.OVERRIDE);

    const gate = canSubmitPacket({
      submissionStatus: auth.submissionStatus,
      reviewStatus: auth.reviewStatus,
      missingDocCount,
      hasPreauthReview,
    });
    if (!gate.ok) {
      this.metrics?.record({
        name: 'preauth_submit_blocked',
        tenantId: input.tenantId,
        dimensions: { reason: gate.reason ?? 'blocked' },
      });
      throw new UnprocessableEntityException(gate.reason);
    }

    const transition = canTransitionSubmission(
      auth.submissionStatus,
      SubmissionStatus.SUBMITTED,
    );
    if (!transition.ok) throw new UnprocessableEntityException(transition.reason);

    const packet = await this.fhirPacket.build({
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
    });
    if (!packet.validation.valid) {
      throw new UnprocessableEntityException({
        code: 'FHIR_VALIDATION_FAILED',
        errors: packet.validation.errors,
      });
    }

    const priorRequest = await this.priorRequestXml.buildFromOrder({
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
    });
    if (!priorRequest.validation.valid) {
      throw new UnprocessableEntityException({
        code: 'PRIOR_REQUEST_XML_INVALID',
        errors: priorRequest.validation.errors,
      });
    }

    let s3Key: string | null = null;
    let s3Etag: string | null = null;
    let s3Bytes: number | null = null;
    try {
      const result = await this.s3.putObject(
        `preauth/${input.tenantId}/${input.serviceOrderId}/${auth.id}.xml`,
        priorRequest.xml,
        'application/xml'
      );
      if (!result.error && !result.stub) {
        s3Key = result.key;
        s3Etag = result.etag ?? null;
        s3Bytes = priorRequest.xml.length;
      } else if (result.stub && !result.error) {
        // Local/dev fallback
        s3Key = result.key;
        s3Bytes = priorRequest.xml.length;
      }
    } catch (e) {
      throw new UnprocessableEntityException('Failed to persist PriorRequest XML to S3');
    }

    if (!s3Key) {
      throw new UnprocessableEntityException('PriorRequest XML persistence failed — submission blocked');
    }

    const transport = uploadTransaction(priorRequest.xml);

    /*
      `preauth.submitted` is the name the §6.4 catalogue publishes for "Prior.Request
      transmitted", and its documented payload is
      `caseId · authorizationId · transactionReference`. The older
      `preauth.packet.submitted` was this module's own name for the same fact, so a
      consumer written against the catalogue subscribed to a topic that never fired.

      Emitting the catalogue name — and keeping the old one declared in the union —
      means new subscribers work as documented. Existing subscribers of the old
      topic are named in the summary rather than silently migrated: switching the
      emitted name is the point, and pretending otherwise by dual-publishing would
      double every downstream side effect.
    */
    const event = makeDomainEvent(
      'preauth.submitted',
      input.tenantId,
      {
        authorizationRequestId: auth.id,
        serviceOrderId: input.serviceOrderId,
        transactionReference: transport.transactionReference,
        caseId: packet.caseId,
      },
      {
        subject: { type: 'ORDER', id: input.serviceOrderId },
        links: {
          self: `/v1/orders/${input.serviceOrderId}/authorization`,
          response: `/v1/orders/${input.serviceOrderId}/authorization/response`,
        },
      },
    );

    await this.prisma.withTenantTx(async (tx) => {
      /*
        Finding C8 tail: `topFactors` was appended to on every submission with no
        bound. A resubmission loop (RejectedTechnical → fix → submit) grows one
        Json column without limit on a row that is read on every assessment, so
        the cost of a retry is paid by every subsequent read. Bounded to the most
        recent entries, newest last, which is the order a reader expects and the
        end the useful entries are at.
      */
      const priorFactors = (
        Array.isArray(auth.topFactors) ? auth.topFactors : []
      ) as object[];
      const nextFactors = [
        ...priorFactors,
        {
          key: 'submission',
          detail: `EDCH ref ${transport.transactionReference}`,
          priorRequestId: priorRequest.priorRequestId,
          s3Key,
          s3Etag,
          artifactBytes: s3Bytes ?? priorRequest.xml.length,
          transportFormat: 'PriorRequest',
        },
      ].slice(-MAX_TOP_FACTORS);

      const result = await tx.authorizationRequest.updateMany({
        where: {
          id: auth.id,
          submissionStatus: auth.submissionStatus,
        },
        data: {
          submissionStatus: SubmissionStatus.SUBMITTED,
          updatedBy: actor,
          topFactors: nextFactors as object[],
        },
      });

      if (result.count === 0) {
        throw new ConflictException('Submission race condition detected: status changed during processing');
      }

      await (tx as any).outboxEvent.create({
        data: {
          tenantId: input.tenantId,
          topic: event.name,
          payload: event as any,
          published: false,
        },
      });
    });

    this.metrics?.record({
      name: 'preauth_submit_total',
      tenantId: input.tenantId,
      dimensions: { submissionStatus: SubmissionStatus.SUBMITTED },
    });

    return {
      authorizationRequestId: auth.id,
      submissionStatus: SubmissionStatus.SUBMITTED,
      transactionReference: transport.transactionReference,
      priorRequestId: priorRequest.priorRequestId,
      priorRequestXml: priorRequest.xml,
      fhirValidation: packet.validation,
      claimUse: (packet.claim.use as string) ?? 'preauthorization',
      s3Key,
      event,
    };
  }
}
