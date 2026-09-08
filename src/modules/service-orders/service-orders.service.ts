import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ServiceOrder } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { isUuid } from '../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../accounts/accounts.service';
import {
  ConsultationNoteDraftStatus,
  LEGAL_NOTE_KIND,
} from '../clinical-documentation/consultation-note.constants';
import { CreateServiceOrderDto } from './dto/create-service-order.dto';
import { CompleteServiceOrderDto } from './dto/complete-service-order.dto';
import { PatientNotificationDto } from './dto/patient-notification.dto';
import {
  PatientDecision,
  ServiceOrderAuthRequirement,
  ServiceOrderReleaseState,
} from './service-orders.constants';
import {
  canPerformService,
  evaluateServiceOrderRelease,
  isValidPatientDecision,
  requiresPatientNotification,
} from './domain/service-order-release.evaluator';
import { TimeBasedCptService } from './services/time-based-cpt.service';
import { TimeBasedUnitsService } from './services/time-based-units.service';

type ServiceOrderWithCpt = Prisma.ServiceOrderGetPayload<{ include: { cptCode: true } }>;

@Injectable()
export class ServiceOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly timeBasedCpt: TimeBasedCptService,
    private readonly timeBasedUnits: TimeBasedUnitsService,
  ) {}

  async createForNote(
    tenantId: string,
    noteId: string,
    actor: AuthenticatedAccount,
    dto: CreateServiceOrderDto,
  ) {
    const clinicianId = this.resolveClinicianId(actor);
    const note = await this.requireLegalNote(tenantId, noteId);
    this.assertNoteEditable(note);
    const cpt = await this.requireActiveCpt(dto.code.trim());
    const timing = this.timeBasedCpt.resolve(cpt);

    if (dto.idempotencyKey?.trim()) {
      const existing = await this.findIdempotentOrder(note.id, dto.idempotencyKey.trim());
      if (existing) {
        return this.serialize(existing, timing);
      }
    }

    const pendingDuplicate = await this.prisma.serviceOrder.findFirst({
      where: {
        tenantId,
        noteId: note.id,
        code: cpt.code,
        deletedAt: null,
        startedAt: null,
        performedAt: null,
      },
      include: { cptCode: true },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingDuplicate) {
      return this.serialize(pendingDuplicate, timing);
    }

    const created = await this.prisma.serviceOrder.create({
      data: {
        tenantId,
        visitId: note.visitId,
        encounterId: note.encounterId,
        noteId: note.id,
        code: cpt.code,
        description: cpt.description,
        orderedById: clinicianId,
        orderedAt: new Date(),
        authRequirement: ServiceOrderAuthRequirement.UnableToDetermine,
        releaseState: ServiceOrderReleaseState.Blocked,
        isTimeBased: timing.isTimeBased,
        startedAt: null,
        endedAt: null,
        units: null,
        performedAt: null,
        createdBy: clinicianId,
        updatedBy: clinicianId,
      },
      include: { cptCode: true },
    });

    if (dto.idempotencyKey?.trim()) {
      await this.rememberIdempotency(note.id, dto.idempotencyKey.trim(), created.id);
    }

    return this.serialize(created, timing);
  }

  async listForNote(tenantId: string, noteId: string) {
    const note = await this.requireLegalNote(tenantId, noteId);
    const orders = await this.prisma.serviceOrder.findMany({
      where: { tenantId, noteId: note.id, deletedAt: null },
      include: { cptCode: true },
      orderBy: { orderedAt: 'asc' },
    });
    return orders.map((order) => this.serialize(order, this.timeBasedCpt.resolve(order.cptCode)));
  }

  async getOrder(tenantId: string, orderId: string) {
    const order = await this.requireOrder(tenantId, orderId);
    return this.serialize(order, this.timeBasedCpt.resolve(order.cptCode));
  }

  async startOrder(tenantId: string, orderId: string, actor: AuthenticatedAccount) {
    const clinicianId = this.resolveClinicianId(actor);
    const order = await this.requireOrder(tenantId, orderId);
    this.assertOrderEditable(order);
    if (order.performedAt) {
      throw new BadRequestException('Completed service orders cannot be restarted.');
    }
    if (order.startedAt) {
      throw new BadRequestException('Service order has already been started.');
    }
    await this.assertReleaseEligibleForPerformance(tenantId, order);

    const startedAt = new Date();
    const updated = await this.prisma.serviceOrder.update({
      where: { id: order.id },
      data: {
        startedAt,
        updatedBy: clinicianId,
      },
      include: { cptCode: true },
    });
    return this.serialize(updated, this.timeBasedCpt.resolve(updated.cptCode));
  }

  async completeOrder(
    tenantId: string,
    orderId: string,
    actor: AuthenticatedAccount,
    dto: CompleteServiceOrderDto,
  ) {
    const clinicianId = this.resolveClinicianId(actor);
    const order = await this.requireOrder(tenantId, orderId);
    this.assertOrderEditable(order);
    if (order.performedAt) {
      throw new BadRequestException('Service order is already completed.');
    }
    await this.assertReleaseEligibleForPerformance(tenantId, order);

    const timingMeta = this.timeBasedCpt.resolve(order.cptCode);
    const endedAt = dto.endedAt ? new Date(dto.endedAt) : new Date();

    if (timingMeta.isTimeBased) {
      if (!order.startedAt) {
        throw new BadRequestException('Time-based services require a recorded start before completion.');
      }
      this.timeBasedUnits.assertValidSpan(order.startedAt, endedAt);
    }

    await this.prisma.serviceOrder.update({
      where: { id: order.id },
      data: {
        endedAt,
        performedAt: endedAt,
        updatedBy: clinicianId,
      },
    });

    const refreshed = await this.requireOrder(tenantId, orderId);
    const calculated = this.timeBasedUnits.calculateUnits(
      timingMeta.isTimeBased,
      refreshed.measuredMinutes,
      timingMeta,
    );

    const updated = await this.prisma.serviceOrder.update({
      where: { id: order.id },
      data: {
        units: calculated.units,
        updatedBy: clinicianId,
      },
      include: { cptCode: true },
    });
    return this.serialize(updated, timingMeta);
  }

  async recordPatientNotification(
    tenantId: string,
    orderId: string,
    actor: AuthenticatedAccount,
    dto: PatientNotificationDto,
  ) {
    const clinicianId = this.resolveClinicianId(actor);
    const order = await this.requireOrder(tenantId, orderId);
    this.assertOrderEditable(order);
    if (order.performedAt) {
      throw new BadRequestException('Performed service orders cannot change patient notification.');
    }
    if (!isValidPatientDecision(dto.decision)) {
      throw new BadRequestException(`Invalid patient decision "${dto.decision}".`);
    }

    if (order.patientDecision && order.patientNotifiedAt) {
      if (order.patientDecision === dto.decision) {
        return this.serialize(order, this.timeBasedCpt.resolve(order.cptCode));
      }
      throw new BadRequestException('Patient decision has already been recorded and cannot be overwritten.');
    }

    const payerDecision = await this.resolvePayerDecision(tenantId, order.id);
    const releaseInput = this.toReleaseInput(order, payerDecision);
    if (!requiresPatientNotification(releaseInput)) {
      throw new BadRequestException('Patient notification is not required for this service order.');
    }

    const notifiedAt = new Date();
    const release = evaluateServiceOrderRelease({
      ...releaseInput,
      patientNotifiedAt: notifiedAt,
      patientDecision: dto.decision,
    });

    const updated = await this.prisma.serviceOrder.update({
      where: { id: order.id },
      data: {
        patientNotifiedAt: notifiedAt,
        patientDecision: dto.decision,
        releaseState: release.allowed ? release.releaseState : ServiceOrderReleaseState.Blocked,
        releaseBlockCode: release.code,
        releaseBlockReason: release.reason,
        releaseEvaluatedAt: new Date(),
        updatedBy: clinicianId,
      },
      include: { cptCode: true },
    });
    return this.serialize(updated, this.timeBasedCpt.resolve(updated.cptCode));
  }

  private async assertReleaseEligibleForPerformance(
    tenantId: string,
    order: ServiceOrderWithCpt,
  ): Promise<void> {
    const payerDecision = await this.resolvePayerDecision(tenantId, order.id);
    const input = this.toReleaseInput(order, payerDecision);
    if (!canPerformService(input)) {
      const evaluated = evaluateServiceOrderRelease(input);
      throw new BadRequestException(
        evaluated.reason || 'Service order is blocked and cannot be performed.',
      );
    }
  }

  private toReleaseInput(
    order: ServiceOrderWithCpt,
    payerDecision: string | null,
  ) {
    return {
      authRequirement: order.authRequirement,
      authorizationNumber: order.authorizationNumber,
      payerDecision,
      patientNotifiedAt: order.patientNotifiedAt,
      patientDecision: order.patientDecision,
      releaseBlockCode: order.releaseBlockCode,
    };
  }

  private async resolvePayerDecision(tenantId: string, orderId: string): Promise<string | null> {
    const auth = await this.prisma.authorizationRequest.findFirst({
      where: { tenantId, serviceOrderId: orderId, deletedAt: null },
      select: { payerDecision: true },
    });
    return auth?.payerDecision ?? null;
  }

  private serialize(order: ServiceOrderWithCpt, timing: ReturnType<TimeBasedCptService['resolve']>) {
    const belowMinimumBillable = Boolean(
      timing.isTimeBased
      && order.measuredMinutes != null
      && order.units == null
      && timing.timeMinimumMinutes != null
      && order.measuredMinutes < timing.timeMinimumMinutes,
    );
    return {
      id: order.id,
      tenantId: order.tenantId,
      visitId: order.visitId,
      encounterId: order.encounterId,
      noteId: order.noteId,
      code: order.code,
      description: order.description,
      orderedById: order.orderedById,
      orderedAt: order.orderedAt.toISOString(),
      authRequirement: order.authRequirement,
      authorizationNumber: order.authorizationNumber,
      releaseState: order.releaseState,
      releaseBlockCode: order.releaseBlockCode,
      releaseBlockReason: order.releaseBlockReason,
      isTimeBased: order.isTimeBased,
      startedAt: order.startedAt?.toISOString() ?? null,
      endedAt: order.endedAt?.toISOString() ?? null,
      measuredMinutes: order.measuredMinutes,
      units: order.units,
      performedAt: order.performedAt?.toISOString() ?? null,
      timeMinimumMinutes: timing.timeMinimumMinutes,
      timeUnitMinutes: timing.timeUnitMinutes,
      belowMinimumBillable,
      patientNotifiedAt: order.patientNotifiedAt?.toISOString() ?? null,
      patientDecision: order.patientDecision ?? null,
    };
  }

  private async requireLegalNote(tenantId: string, noteId: string) {
    const note = await this.prisma.consultationNote.findFirst({
      where: { id: noteId, deletedAt: null },
    });
    if (!note) throw new NotFoundException(`Consultation note ${noteId} not found.`);
    if (note.tenantId !== tenantId) {
      throw new ForbiddenException('Consultation note belongs to another tenant.');
    }
    if (note.noteKind !== LEGAL_NOTE_KIND) {
      throw new BadRequestException('Service orders must attach to a legal consultation note.');
    }
    return note;
  }

  private assertNoteEditable(note: { status: string; signedAt: Date | null; caseId: string | null }) {
    if (note.status !== ConsultationNoteDraftStatus.DRAFT || note.signedAt) {
      throw new BadRequestException('Signed consultation notes cannot receive new service orders in WP-172.');
    }
    if (note.caseId) {
      throw new BadRequestException('Case-linked consultation notes cannot be modified in WP-172.');
    }
  }

  private async requireOrder(tenantId: string, orderId: string): Promise<ServiceOrderWithCpt> {
    const order = await this.prisma.serviceOrder.findFirst({
      where: { id: orderId, deletedAt: null },
      include: { cptCode: true },
    });
    if (!order) throw new NotFoundException(`Service order ${orderId} not found.`);
    if (order.tenantId !== tenantId) {
      throw new ForbiddenException('Service order belongs to another tenant.');
    }
    return order;
  }

  private assertOrderEditable(order: ServiceOrder) {
    if (order.deletedAt) {
      throw new BadRequestException('Service order is not editable.');
    }
  }

  private async requireActiveCpt(code: string) {
    const cpt = await this.prisma.dictCpt.findUnique({ where: { code } });
    if (!cpt || !cpt.active) {
      throw new BadRequestException(`CPT code "${code}" is invalid or inactive.`);
    }
    return cpt;
  }

  private resolveClinicianId(actor: AuthenticatedAccount): string {
    const candidate = (actor.id ?? '').trim();
    if (!isUuid(candidate)) {
      throw new BadRequestException('A valid clinician AppUser id is required.');
    }
    return candidate;
  }

  /** In-memory idempotency map for tests; production uses pending-duplicate detection. */
  private idempotencyIndex = new Map<string, string>();

  private idempotencyKey(noteId: string, key: string) {
    return `${noteId}:${key}`;
  }

  private async findIdempotentOrder(noteId: string, key: string) {
    const orderId = this.idempotencyIndex.get(this.idempotencyKey(noteId, key));
    if (!orderId) return null;
    return this.prisma.serviceOrder.findFirst({
      where: { id: orderId, noteId, deletedAt: null },
      include: { cptCode: true },
    });
  }

  private async rememberIdempotency(noteId: string, key: string, orderId: string) {
    this.idempotencyIndex.set(this.idempotencyKey(noteId, key), orderId);
  }
}
