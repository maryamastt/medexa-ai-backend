import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import type { CreateServiceOrderDto } from '../dto/create-service-order.dto';

/**
 * Placing a service order on a visit.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * Pre-authorization is order-scoped (WP-173): the service order is the subject
 * of the determination, and one visit may hold several orders in different
 * authorization states at once. Until now `serviceOrder.create` appeared in
 * exactly one place in the codebase — the demo bootstrap — with no route, so
 * the entity the whole agent hangs off could not be produced through the API.
 * Eligibility could run, a visit could exist, and the chain stopped one step
 * short of the thing pre-auth reads.
 *
 * ── What this deliberately does not do ─────────────────────────────────────
 * It does not decide `authRequirement`, and it does not release the order. Both
 * columns keep their schema defaults — `UnableToDetermine` and `Blocked` —
 * because an order is blocked by default and released *on a determination*.
 * Step 1 owns that decision, from the policy table, after the order exists.
 */
@Injectable()
export class ServiceOrderService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    tenantId: string,
    visitId: string,
    actorUserId: string,
    dto: CreateServiceOrderDto,
  ) {
    if (!this.prisma?.enabled) {
      throw new NotFoundException('Database is not configured');
    }

    const visit = await this.prisma.db.visit.findFirst({
      where: { id: visitId, tenantId, deletedAt: null },
      select: { id: true, patientId: true, facilityId: true, coverageId: true },
    });
    if (!visit) {
      throw new NotFoundException(`Visit ${visitId} not found`);
    }

    // service_order.code has an FK onto dict_cpt with ON DELETE RESTRICT. Left
    // to the database this surfaces as a 500 on a caller mistake; checked here
    // it is a 422 that names the problem.
    const cpt = await this.prisma.db.dictCpt.findUnique({
      where: { code: dto.code },
      select: { code: true, active: true },
    });
    if (!cpt) {
      throw new UnprocessableEntityException({
        code: 'UNKNOWN_SERVICE_CODE',
        message:
          `Service code ${dto.code} is not in the CPT dictionary. An order ` +
          `cannot reference a code the policy table can never be keyed against.`,
      });
    }

    // ordered_by is a restricted FK onto app_user. A token subject that was
    // never provisioned would otherwise fail deep in the insert.
    const orderedBy = await this.prisma.db.appUser.findFirst({
      where: { id: actorUserId },
      select: { id: true },
    });
    if (!orderedBy) {
      throw new UnprocessableEntityException({
        code: 'ACTOR_NOT_PROVISIONED',
        message:
          'The acting principal has no app_user record, so the order would ' +
          'have no clinician of record. Provision the user before ordering.',
      });
    }

    const encounterId = await this.resolveEncounter(tenantId, visitId, visit, dto);

    const order = await this.prisma.db.serviceOrder.create({
      data: {
        tenantId,
        visitId,
        encounterId,
        code: dto.code,
        description: dto.description,
        orderedById: orderedBy.id,
        orderedAt: dto.orderedAt ? new Date(dto.orderedAt) : new Date(),
        units: dto.units ?? 1,
        // authRequirement and releaseState are intentionally omitted — see the
        // class comment. The schema defaults are the contract.
        createdBy: actorUserId,
        updatedBy: actorUserId,
      },
      select: {
        id: true,
        visitId: true,
        encounterId: true,
        code: true,
        description: true,
        units: true,
        orderedAt: true,
        authRequirement: true,
        releaseState: true,
      },
    });

    return {
      ...order,
      // Said explicitly so a caller does not read the defaults as a decision.
      note:
        'Order placed and held. authRequirement is undetermined until the ' +
        'WP-62 policy lookup runs — POST authorization/assess to determine it.',
    };
  }

  /**
   * An order cannot exist without an encounter (`encounter_id` is NOT NULL).
   * Prefer one the caller named, then the visit's most recent open encounter,
   * and only then open one — so repeated ordering on a visit does not scatter
   * orders across a new encounter each time.
   */
  private async resolveEncounter(
    tenantId: string,
    visitId: string,
    visit: { patientId: string; facilityId: string; coverageId: string | null },
    dto: CreateServiceOrderDto,
  ): Promise<string> {
    if (dto.encounterId) {
      const named = await this.prisma.db.encounter.findFirst({
        where: { id: dto.encounterId, tenantId, visitId, deletedAt: null },
        select: { id: true },
      });
      if (!named) {
        throw new UnprocessableEntityException({
          code: 'ENCOUNTER_NOT_ON_VISIT',
          message: `Encounter ${dto.encounterId} does not belong to visit ${visitId}.`,
        });
      }
      return named.id;
    }

    const open = await this.prisma.db.encounter.findFirst({
      where: { tenantId, visitId, deletedAt: null, endAt: null },
      orderBy: { startAt: 'desc' },
      select: { id: true },
    });
    if (open) return open.id;

    const created = await this.prisma.db.encounter.create({
      data: {
        tenantId,
        visitId,
        patientId: visit.patientId,
        coverageId: visit.coverageId,
        facilityId: visit.facilityId,
        startAt: new Date(),
      },
      select: { id: true },
    });
    return created.id;
  }
}
