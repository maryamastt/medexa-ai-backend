import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  buildClinicalFacts,
  type ClinicalFactsInput,
} from '../domain/clinical-facts.builder';

export interface OrderContext {
  serviceOrderId: string;
  tenantId: string;
  visitId: string;
  encounterId: string;
  procedureCode: string;
  description: string;
  authRequirement: string;
  authorizationNumber: string | null;
  releaseState: string;
  noteId: string | null;
  payerName: string | null;
  payerCode: string | null;
  planName: string | null;
  caseId: string | null;
  facilityId: string | null;
  encounterClass: string | null;
  eligibilityAuthRequired: boolean | null;
  diagnosisCodes: string[];
  facts: Record<string, unknown>;
}

/**
 * Loads ServiceOrder aggregate + builds MN clinical facts bag.
 * Fail-closed on missing tenant/order.
 */
@Injectable()
export class ClinicalFactsService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async loadOrderContext(
    tenantId: string,
    serviceOrderId: string,
  ): Promise<OrderContext> {
    if (!this.prisma?.enabled) {
      throw new NotFoundException('Database is not configured');
    }

    const order = await this.prisma.db.serviceOrder.findFirst({
      where: { id: serviceOrderId, tenantId, deletedAt: null },
      include: {
        visit: {
          include: {
            coverage: { include: { payer: true } },
            cases: {
              where: { deletedAt: null },
              take: 1,
              orderBy: { createdAt: 'desc' },
              include: {
                payer: true,
                diagnoses: { where: { deletedAt: null }, orderBy: { ordinal: 'asc' } },
              },
            },
            eligibilityChecks: {
              where: { isCurrent: true, deletedAt: null },
              take: 1,
              orderBy: { createdAt: 'desc' },
            },
          },
        },
        encounter: true,
        note: {
          include: {
            sections: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`ServiceOrder ${serviceOrderId} not found`);
    }

    const caseRow = order.visit.cases[0] ?? null;
    const eligibility = order.visit.eligibilityChecks[0] ?? null;
    const payer =
      caseRow?.payer ?? order.visit.coverage?.payer ?? null;

    const noteStructured: Record<string, unknown> = {};
    for (const section of order.note?.sections ?? []) {
      const structured = section.structured;
      if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
        Object.assign(noteStructured, structured as Record<string, unknown>);
      }
    }

    const diagnosisCodes = (caseRow?.diagnoses ?? []).map((d) => d.code);

    // Observations via service lines on case (best-effort)
    const observations: Record<string, unknown> = {};
    if (caseRow) {
      const lines = await this.prisma.db.serviceLine.findMany({
        where: { caseId: caseRow.id, deletedAt: null, code: order.code },
        include: { observations: { where: { deletedAt: null } } },
        take: 5,
      });
      for (const line of lines) {
        for (const obs of line.observations) {
          observations[obs.code] = obs.value;
          observations[obs.obsType] = obs.value;
        }
      }
    }

    const factsInput: ClinicalFactsInput = {
      procedureCode: order.code,
      encounterClass:
        order.encounter?.encounterType ?? order.visit.visitType ?? null,
      payer: payer?.name ?? payer?.payerCode ?? null,
      planType: order.visit.coverage?.planName ?? null,
      facilityId: order.visit.facilityId ?? null,
      diagnosisCodes,
      observations,
      noteStructured,
      eligibilityFacts: {
        eligibility_auth_required: eligibility?.authRequired ?? null,
        eligibility_outcome: eligibility?.outcome ?? null,
        readiness_score: eligibility?.readinessScore ?? null,
      },
    };

    return {
      serviceOrderId: order.id,
      tenantId: order.tenantId,
      visitId: order.visitId,
      encounterId: order.encounterId,
      procedureCode: order.code,
      description: order.description,
      authRequirement: order.authRequirement,
      authorizationNumber: order.authorizationNumber,
      releaseState: order.releaseState,
      noteId: order.noteId,
      payerName: payer?.name ?? null,
      payerCode: payer?.payerCode ?? null,
      planName: order.visit.coverage?.planName ?? null,
      caseId: caseRow?.id ?? null,
      facilityId: order.visit.facilityId ?? null,
      encounterClass: factsInput.encounterClass ?? null,
      eligibilityAuthRequired: eligibility?.authRequired ?? null,
      diagnosisCodes,
      facts: buildClinicalFacts(factsInput),
    };
  }
}
