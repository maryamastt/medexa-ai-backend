import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DiagnosisType } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import {
  caseToFhirClaim,
  type CaseForClaimMapper,
} from '../../../fhir/mappers/claim.mapper';
import { validateResource } from '../../../fhir/validators/fhir-validator';

/**
 * Phase 4 — Build FHIR Claim (use=preauthorization) for one service order.
 * Attaches necessityNarrative as supportingInfo when present.
 */
@Injectable()
export class FhirPacketService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async build(input: {
    tenantId: string;
    serviceOrderId: string;
  }): Promise<{
    claim: Record<string, unknown>;
    validation: { valid: boolean; errors: unknown[] };
    caseId: string;
  }> {
    if (!this.prisma?.enabled) {
      throw new BadRequestException('Database is not configured');
    }

    const order = await this.prisma.db.serviceOrder.findFirst({
      where: {
        id: input.serviceOrderId,
        tenantId: input.tenantId,
        deletedAt: null,
      },
      include: {
        authorizationRequest: true,
        visit: {
          include: {
            cases: {
              where: { deletedAt: null },
              take: 1,
              orderBy: { createdAt: 'desc' },
              include: {
                payer: true,
                patient: true,
                coverage: true,
                encounter: true,
                diagnoses: { where: { deletedAt: null }, orderBy: { ordinal: 'asc' } },
                serviceLines: {
                  where: { deletedAt: null },
                  include: { observations: { where: { deletedAt: null } } },
                },
              },
            },
          },
        },
        encounter: true,
      },
    });
    if (!order) throw new NotFoundException('ServiceOrder not found');

    const caseRow = order.visit.cases[0];
    if (!caseRow) {
      throw new UnprocessableEntityException(
        'Case required to build FHIR Claim packet',
      );
    }

    // Prefer order-matching service line; else synthesize a minimal line from the order
    const matched = caseRow.serviceLines.filter((l) => l.code === order.code);
    const serviceLinesForClaim =
      matched.length > 0
        ? matched.map((l) => ({
            id: l.id,
            code: l.code,
            description: l.description,
            quantity: l.quantity,
            netAed: l.netAed,
            codeSystem: String(l.codeSystem ?? 'CPT'),
            observations: l.observations?.map((o) => ({
              obsType: o.obsType,
              code: o.code,
              value: o.value,
            })),
          }))
        : [
            {
              id: order.id,
              code: order.code,
              description: order.description,
              quantity: { toString: () => '1' },
              netAed: { toString: () => '0' },
              codeSystem: 'CPT',
              observations: [] as Array<{
                obsType: string;
                code: string;
                value: string | null;
              }>,
            },
          ];

    const mapperInput: CaseForClaimMapper = {
      id: caseRow.id,
      caseRef: caseRow.caseRef,
      createdAt: caseRow.createdAt,
      tenantId: caseRow.tenantId,
      payer: caseRow.payer,
      patient: caseRow.patient,
      encounter: caseRow.encounter ?? order.encounter,
      coverage: caseRow.coverage
        ? { id: caseRow.coverage.id, memberId: caseRow.coverage.memberId }
        : null,
      diagnoses: caseRow.diagnoses.map((d) => ({
        id: d.id,
        ordinal: d.ordinal,
        type: d.type as DiagnosisType,
        code: d.code,
        description: d.description,
      })),
      serviceLines: serviceLinesForClaim,
    };

    const claim = caseToFhirClaim(mapperInput, {
      use: 'preauthorization',
      status: 'active',
    }) as Record<string, unknown>;

    // Attach medical necessity narrative as supportingInfo
    const authReq = Array.isArray(order.authorizationRequest)
      ? order.authorizationRequest[0]
      : order.authorizationRequest;
    const narrative = authReq?.necessityNarrative?.trim();
    if (narrative) {
      const supportingInfo = Array.isArray(claim.supportingInfo)
        ? [...(claim.supportingInfo as unknown[])]
        : [];
      const seq = supportingInfo.length + 1;
      supportingInfo.push({
        sequence: seq,
        category: { text: 'clinical-notes' },
        code: { text: 'medical-necessity-narrative' },
        valueString: narrative,
      });
      claim.supportingInfo = supportingInfo;
      // Link first item to this info sequence when present
      if (Array.isArray(claim.item) && claim.item[0]) {
        const item = claim.item[0] as Record<string, unknown>;
        const infoSeq = Array.isArray(item.informationSequence)
          ? [...(item.informationSequence as number[]), seq]
          : [seq];
        item.informationSequence = infoSeq;
      }
    }

    // Order-scoped identity on Claim
    claim.id = authReq?.id ?? order.id;
    claim.extension = [
      ...((claim.extension as unknown[]) ?? []),
      {
        url: 'https://medexa.ai/fhir/StructureDefinition/service-order-id',
        valueString: order.id,
      },
    ];

    const validation = validateResource(claim, 'Claim');
    return {
      claim,
      validation: {
        valid: validation.valid,
        errors: validation.errors,
      },
      caseId: caseRow.id,
    };
  }
}
