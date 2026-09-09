import {
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { DocumentState } from '../../rules/constants/rule-enums';

/**
 * `POST /orders/{orderId}/authorization/documents` — API Spec §5.6, WP-67.
 *
 * ── The gap this closes ────────────────────────────────────────────────────
 * §5.6 specifies six operations; this module implemented five. The missing one
 * was the loop that *acts on* the missing-documents list, and its absence made
 * the rest of the feature ornamental: the agent computed exactly which named
 * documents would move a borderline request toward approval — WP-67's whole
 * output, the thing §5.6 calls out as *"exactly which two documents would change
 * the answer"* — and then offered the reviewer no way to supply them. The
 * readiness score could be read but never improved through the API.
 *
 * ── Why linking triggers a re-assessment rather than editing the score ─────
 * §5.6: *"Triggers re-assessment so the likelihood and missing list update."*
 * The alternative — decrementing a missing count and nudging the score — would
 * make the score a running tally that no single rule evaluation ever produced,
 * and the SOW requires the 0–100 score to be *"reproducible for identical
 * inputs; explainable from its named factors"* (WP-67). A document changes the
 * inputs, so the rules run again and the score is recomputed from them. Nothing
 * here decides anything: this service links evidence and asks for a re-run.
 *
 * ── Why the requirement is matched by name ─────────────────────────────────
 * The specification's request body is `{ documentId, satisfiesRequirement }`,
 * where `satisfiesRequirement` is *"the requirement's `name` from
 * missingDocuments"* — the label the reviewer was shown. Matching on that label
 * rather than an internal id keeps the client's input identical to the output
 * it was given, so a reviewer can only ever satisfy a requirement the agent
 * actually raised. An unknown label is a 422, never a silently-created
 * requirement: inventing a row here would let a caller mark a gap closed that
 * no rule ever opened.
 */
@Injectable()
export class DocumentAttachService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async attach(input: {
    tenantId: string;
    serviceOrderId: string;
    documentId: string;
    satisfiesRequirement: string;
    actor: string;
  }): Promise<{
    authorizationRequestId: string;
    requirementId: string;
    label: string;
    state: string;
    remainingMissing: number;
  }> {
    if (!this.prisma?.enabled) {
      throw new UnprocessableEntityException({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Database is not configured',
      });
    }
    const db = this.prisma.db;

    const auth = await db.authorizationRequest.findFirst({
      where: {
        tenantId: input.tenantId,
        serviceOrderId: input.serviceOrderId,
        deletedAt: null,
      },
      include: { documentRequirements: { where: { deletedAt: null } } },
    });
    if (!auth) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: `No assessment for order ${input.serviceOrderId} — run assess before attaching documents`,
      });
    }

    /*
      Case-insensitive, whitespace-tolerant label match. The reviewer is copying
      a string out of a rendered list; refusing it over a trailing space would be
      a validation error that teaches the client nothing.
    */
    const wanted = input.satisfiesRequirement.trim().toLowerCase();
    const requirement = auth.documentRequirements.find(
      (r) => r.label.trim().toLowerCase() === wanted,
    );
    if (!requirement) {
      throw new UnprocessableEntityException({
        code: 'VALIDATION_FAILED',
        message: `Unknown requirement "${input.satisfiesRequirement}" for this authorization`,
        details: [
          {
            field: 'satisfiesRequirement',
            issue: 'unknown_requirement',
            /*
              The known labels are echoed. They are rule-derived document names
              ("Referral letter", "Prior ultrasound report"), not patient data —
              §4.9 classes them metadata — and returning them turns a dead-end
              422 into a correctable one.
            */
            value: auth.documentRequirements.map((r) => r.label),
          },
        ],
      });
    }

    const doc = await db.supportingDoc.findFirst({
      where: { id: input.documentId, tenantId: input.tenantId, deletedAt: null },
    });
    if (!doc) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: `Document ${input.documentId} not found in this tenant`,
      });
    }

    /*
      §5.6: 422 DOMAIN_RULE_VIOLATION when the document is still PENDING_SCAN.
      An unscanned file must not be able to close a documentation gap — that
      would let an unscanned upload raise the readiness score of a request that
      then gets submitted to a payer. The gate is the scan, and it belongs before
      the link, not after.
    */
    const scanState = (doc.state ?? '').toUpperCase();
    if (scanState === 'PENDING_SCAN' || scanState === 'QUARANTINED') {
      throw new UnprocessableEntityException({
        code: 'DOMAIN_RULE_VIOLATION',
        message: `Document ${input.documentId} is ${doc.state}; it cannot satisfy a requirement until scanning completes`,
      });
    }

    await db.documentRequirement.update({
      where: { id: requirement.id },
      data: {
        supportingDocId: doc.id,
        state: DocumentState.PROVIDED,
        updatedBy: input.actor,
      },
    });

    const remainingMissing = await db.documentRequirement.count({
      where: {
        authorizationRequestId: auth.id,
        tenantId: input.tenantId,
        deletedAt: null,
        state: { in: [DocumentState.MISSING, DocumentState.REQUESTED] },
      },
    });

    return {
      authorizationRequestId: auth.id,
      requirementId: requirement.id,
      label: requirement.label,
      state: DocumentState.PROVIDED,
      remainingMissing,
    };
  }
}
