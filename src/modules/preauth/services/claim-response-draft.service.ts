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

/**
 * WP-68 — build draft FHIR ClaimResponse for reviewer (before payer responds).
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
      citedRule: (topRule as { ruleKey?: string } | undefined)?.ruleKey ?? topRule?.rule_id ?? null,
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
