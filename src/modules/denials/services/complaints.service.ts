import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { CreateComplaintDto } from '../dto/create-complaint.dto';
import { EscalateComplaintDto } from '../dto/escalate-complaint.dto';

@Injectable()
export class ComplaintsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * WP-95 Complaints & Grievances intake
   * Logs a beneficiary or provider complaint against a payer breach.
   */
  async createComplaint(
    tenantId: string,
    dto: CreateComplaintDto,
    actorId = 'system',
  ) {
    // Standard regulatory resolution deadline: 30 days from intake
    const deadlineAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    return this.prisma.complaintCase.create({
      data: {
        tenantId,
        caseId: dto.caseId ?? null,
        category: dto.category,
        detail: dto.detail,
        status: 'LOGGED',
        intakeSource: dto.intakeSource ?? 'MANUAL',
        deadlineAt,
        createdBy: actorId,
        updatedBy: actorId,
      },
    });
  }

  /**
   * WP-95 Escalation to formal DHIC grievance
   * Triggered when internal remedies are exhausted.
   */
  async escalateToGrievance(
    tenantId: string,
    complaintId: string,
    dto: EscalateComplaintDto,
    actorId = 'system',
  ) {
    const existing = await this.prisma.complaintCase.findFirst({
      where: { id: complaintId, tenantId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException(`ComplaintCase ${complaintId} not found`);
    }

    const updatedDetail = dto.reason
      ? `${existing.detail}\n\n[ESCALATION REASON]: ${dto.reason}${
          dto.notes ? ` (${dto.notes})` : ''
        }`
      : existing.detail;

    return this.prisma.complaintCase.update({
      where: { id: complaintId },
      data: {
        status: 'ESCALATED_TO_GRIEVANCE',
        detail: updatedDetail,
        updatedBy: actorId,
      },
    });
  }

  /**
   * List tenant-scoped complaints
   */
  async listComplaints(tenantId: string) {
    return this.prisma.complaintCase.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /**
   * Get complaint case by ID
   */
  async getComplaintById(complaintId: string) {
    const complaint = await this.prisma.complaintCase.findFirst({
      where: { id: complaintId, deletedAt: null },
      include: { case: true },
    });

    if (!complaint) {
      throw new NotFoundException(`ComplaintCase ${complaintId} not found`);
    }

    return complaint;
  }
}
