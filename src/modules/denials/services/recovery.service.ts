import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { CreateRecoveryDto } from '../dto/create-recovery.dto';
import { RespondRecoveryDto, RecoveryAction } from '../dto/respond-recovery.dto';
import { CreateHicalDto } from '../dto/create-hical.dto';

@Injectable()
export class RecoveryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * WP-96 Claims Audit & Recovery case intake (payer clawback / subrogation)
   */
  async createRecoveryCase(
    tenantId: string,
    dto: CreateRecoveryDto,
    actorId = 'system',
  ) {
    const isFwa = dto.fwaFlag ?? false;
    const hicalRequired = dto.hicalRequired ?? isFwa;

    const recovery = await this.prisma.recoveryCase.create({
      data: {
        tenantId,
        caseId: dto.caseId ?? null,
        reason: dto.reason,
        subrogationTarget: dto.subrogationTarget ?? null,
        amountAed: new Prisma.Decimal(dto.amountAed),
        status: 'FLAGGED',
        fwaFlag: isFwa,
        hicalRequired,
        createdBy: actorId,
        updatedBy: actorId,
      },
    });

    // WP-94 — Auto-generate HICAL draft if FWA flag / HICAL mandated under Law 11/2013
    if (hicalRequired) {
      await this.generateHicalReport(
        tenantId,
        { recoveryCaseId: recovery.id },
        actorId,
      );
    }

    return recovery;
  }

  /**
   * WP-96 Respond to recovery demand (Contest, Accept, or Dispute)
   */
  async respondToRecovery(
    tenantId: string,
    recoveryId: string,
    dto: RespondRecoveryDto,
    actorId = 'system',
  ) {
    const existing = await this.prisma.recoveryCase.findFirst({
      where: { id: recoveryId, tenantId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException(`RecoveryCase ${recoveryId} not found`);
    }

    let newStatus = existing.status;
    if (dto.action === RecoveryAction.CONTEST || dto.action === RecoveryAction.DISPUTE) {
      newStatus = 'DISPUTED';
    } else if (dto.action === RecoveryAction.ACCEPT) {
      newStatus = 'CLOSED';
    }

    return this.prisma.recoveryCase.update({
      where: { id: recoveryId },
      data: {
        status: newStatus,
        updatedBy: actorId,
      },
    });
  }

  /**
   * List tenant-scoped recovery cases
   */
  async listRecoveryCases(tenantId: string) {
    return this.prisma.recoveryCase.findMany({
      where: { tenantId, deletedAt: null },
      include: { hicalReports: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /**
   * Get recovery case by ID
   */
  async getRecoveryCaseById(recoveryId: string) {
    const recovery = await this.prisma.recoveryCase.findFirst({
      where: { id: recoveryId, deletedAt: null },
      include: { case: true, hicalReports: true },
    });

    if (!recovery) {
      throw new NotFoundException(`RecoveryCase ${recoveryId} not found`);
    }

    return recovery;
  }

  /**
   * WP-94 Generate HICAL report draft under Law 11/2013
   */
  async generateHicalReport(
    tenantId: string,
    dto: CreateHicalDto,
    actorId = 'system',
  ) {
    if (!dto.recoveryCaseId && !dto.denialCaseId) {
      throw new BadRequestException(
        'HICAL report must link to either a recoveryCaseId or a denialCaseId',
      );
    }

    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const reportRef = `HCL-${dateStr}-${randomSuffix}`;

    if (dto.recoveryCaseId) {
      const recovery = await this.prisma.recoveryCase.findFirst({
        where: { id: dto.recoveryCaseId, tenantId, deletedAt: null },
      });
      if (!recovery) {
        throw new NotFoundException(`RecoveryCase ${dto.recoveryCaseId} not found`);
      }
    }

    if (dto.denialCaseId) {
      const denial = await this.prisma.denialCase.findFirst({
        where: { id: dto.denialCaseId, tenantId, deletedAt: null },
      });
      if (!denial) {
        throw new NotFoundException(`DenialCase ${dto.denialCaseId} not found`);
      }
    }

    return this.prisma.hicalReport.create({
      data: {
        tenantId,
        recoveryCaseId: dto.recoveryCaseId ?? (dto.denialCaseId as string), // FK fallback if needed
        denialCaseId: dto.denialCaseId ?? null,
        reportRef,
        submittedTo: 'DHIC',
        lawReference: dto.lawReference ?? 'Law 11/2013',
        status: 'DRAFT',
        createdBy: actorId,
        updatedBy: actorId,
      },
    });
  }

  /**
   * WP-94 File HICAL report with DHIC
   */
  async fileHicalReport(tenantId: string, reportId: string, actorId = 'system') {
    const report = await this.prisma.hicalReport.findFirst({
      where: { id: reportId, tenantId, deletedAt: null },
    });

    if (!report) {
      throw new NotFoundException(`HicalReport ${reportId} not found`);
    }

    const now = new Date();
    const updatedReport = await this.prisma.hicalReport.update({
      where: { id: reportId },
      data: {
        status: 'FILED',
        filedAt: now,
        updatedBy: actorId,
      },
    });

    // Update parent denialCase or recoveryCase with HICAL reference if linked
    if (report.denialCaseId) {
      await this.prisma.denialCase.update({
        where: { id: report.denialCaseId },
        data: {
          hicalReference: report.reportRef,
          hicalFiledAt: now,
        },
      });
    }

    return updatedReport;
  }
}
