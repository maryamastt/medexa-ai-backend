import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { preauthToClaimResponse } from '../../../fhir/mappers/preauth-claim-response.mapper';
import { validateResource } from '../../../fhir/validators/fhir-validator';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { serializeAuthorizationRequest } from '../serializers/authorization-request.serializer';
import {
  PayerDecision,
  normalizePayerDecisionValue,
  toApiPayerDecision,
} from '../constants/preauth-enums';

/**
 * WP-68 — the drafted FHIR `ClaimResponse`, and the payer's answer to it.
 *
 * ── Two artifacts, deliberately not one endpoint ───────────────────────────
 * These are different documents that happen to share a FHIR resource type, and
 * conflating them was a live defect:
 *
 *   · **The draft (WP-68).** What the *agent* recommends — Approve / Partial /
 *     Deny with the cited rule and the readiness score. It exists before
 *     anything is sent and is, in the SOW's words, *"never actioned until a
 *     human decides"*.
 *   · **The payer's response (WP-47).** What the *payer* actually decided,
 *     mapped from the PriorAuthorization transaction. It exists only after
 *     submission and only once the payer has answered.
 *
 * API Spec §5.6 gives `GET /orders/{id}/authorization/response` to the second
 * and states its failure mode explicitly: *"404 NOT_FOUND (no response received
 * yet — the case is still awaiting the payer)."* This module served the *draft*
 * at that address and never 404'd, so a spec-conformant client reading an
 * `Approve` draft would conclude the payer had approved a request that had not
 * been sent. That is the same category of error the whole agent exists to
 * prevent — treating a recommendation as a payer commitment — and it is the one
 * divergence here with a clinical and financial consequence, because a released
 * service is a cost already incurred.
 *
 * The draft now lives at `.../response/draft`, and `.../response` answers only
 * for a decision that actually arrived.
 */
@Injectable()
export class ClaimResponseDraftService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async build(tenantId: string, serviceOrderId: string) {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }
    const db = this.prisma.db as PrismaClient;
    const auth = await db.authorizationRequest.findFirst({
      where: { tenantId, serviceOrderId, deletedAt: null },
      include: {
        ruleLayerResults: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
        serviceOrder: {
          include: {
            visit: {
              include: {
                patient: true,
                cases: {
                  where: { deletedAt: null },
                  take: 1,
                  orderBy: { createdAt: 'desc' },
                  include: {
                    payer: true,
                    serviceLines: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' } },
                  },
                },
                coverage: { include: { payer: true } },
              },
            },
          },
        },
      },
    });
    if (!auth) {
      throw new NotFoundException(
        `AuthorizationRequest for order ${serviceOrderId} not found`,
      );
    }

    const serialized = serializeAuthorizationRequest(auth);
    const serviceOrder = auth.serviceOrder;
    if (!serviceOrder) {
      throw new NotFoundException(
        `ServiceOrder for authorization ${auth.id} not found`,
      );
    }
    const caseRow = serviceOrder.visit.cases[0];
    const payer =
      caseRow?.payer ??
      serviceOrder.visit.coverage?.payer ??
      null;
    const topRule = auth.ruleLayerResults[0];
    const matchedLines =
      caseRow?.serviceLines.filter((l) => l.code === serviceOrder.code) ?? [];
    const lineSource =
      matchedLines.length > 0
        ? matchedLines
        : [
            {
              ordinal: 1,
              code: serviceOrder.code,
              description: serviceOrder.description,
              authDecision: 'PENDING',
            },
          ];

    const claimResponse = preauthToClaimResponse({
      tenantId,
      authorizationRequestId: auth.id,
      serviceOrderId,
      caseId: caseRow?.id ?? serviceOrder.visitId,
      claimRef: caseRow?.caseRef ?? serviceOrderId,
      patientId:
        serviceOrder.visit.patient?.id ??
        caseRow?.patientId ??
        serviceOrder.visit.patientId,
      payerCode: payer?.payerCode ?? payer?.name ?? 'UNKNOWN',
      payerName: payer?.name ?? payer?.payerCode ?? 'Unknown payer',
      requirement: auth.requirement,
      policyRef: null,
      decisionCode: auth.decisionCode,
      reviewStatus: auth.reviewStatus,
      payerDecision: auth.payerDecision,
      readinessScore: auth.readinessScore ?? auth.approvalLikelihood,
      necessityNarrative: auth.necessityNarrative || undefined,
      citedRule: (topRule as { ruleKey?: string } | undefined)?.ruleKey ?? topRule?.ruleId ?? null,
      lines: lineSource.map((line, idx) => ({
        sequence: idx + 1,
        code: line.code,
        description: line.description,
        authDecision: mapAuthDecisionFromAuth(auth.decisionCode, auth.payerDecision),
      })),
    });

    const validation = validateResource(claimResponse, 'ClaimResponse');
    return {
      draft: true,
      serviceOrderId,
      authorizationRequestId: auth.id,
      reviewStatus: serialized.reviewStatus,
      payerDecision: serialized.payerDecision,
      claimResponse,
      validation,
    };
  }

  /**
   * The payer's decision, as the canonical `ClaimResponse` (API Spec §5.6, WP-47).
   *
   * 404 while `payerDecision` is still `Pending` — that is the specification's
   * stated behaviour and it is the honest one: "the payer has not answered" is
   * not an outcome, and returning a body would require inventing one. A client
   * distinguishes "still waiting" from "denied" by the status code, which is
   * exactly the distinction a reviewer needs and the draft endpoint could never
   * express.
   */
  async payerResponse(tenantId: string, serviceOrderId: string) {
    const draft = await this.build(tenantId, serviceOrderId);

    if (
      normalizePayerDecisionValue(draft.payerDecision) === PayerDecision.PENDING
    ) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message:
          'No payer response received yet for this order — the case is still awaiting the payer. ' +
          'The drafted agent recommendation is at .../authorization/response/draft.',
      });
    }

    return {
      draft: false,
      serviceOrderId,
      authorizationRequestId: draft.authorizationRequestId,
      outcome: toApiPayerDecision(draft.payerDecision),
      claimResponse: draft.claimResponse,
      validation: draft.validation,
    };
  }
}

function mapAuthDecisionFromAuth(
  decisionCode: string | null,
  payerDecision: string,
): 'Approve' | 'Deny' | 'Partial' | 'Pending' {
  if (payerDecision === 'Approved') return 'Approve';
  if (payerDecision === 'Denied') return 'Deny';
  if (payerDecision === 'Partial') return 'Partial';
  if (decisionCode === 'NOT_REQUIRED') return 'Approve';
  if (decisionCode === 'BLOCKED_RULE_VIOLATION') return 'Deny';
  return 'Pending';
}
