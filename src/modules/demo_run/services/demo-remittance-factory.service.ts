import { Injectable, NotFoundException } from '@nestjs/common';
import { RemittanceIngestDto } from '../../reconciliation/dto/ingest-remittance.dto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { DemoRemittanceKnobs } from '../profiles/demo-patient-profiles';

@Injectable()
export class DemoRemittanceFactoryService {
  constructor(private readonly prisma: PrismaService) {}

  async buildFromClaim(
    caseId: string,
    tenantId: string,
    knobs: DemoRemittanceKnobs,
  ): Promise<RemittanceIngestDto> {
    const kase = await this.prisma.case.findFirst({
      where: { id: caseId, tenantId },
      include: {
        payer: true,
        serviceLines: { orderBy: { createdAt: 'asc' } },
        claimSubmissions: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!kase) {
      throw new NotFoundException(`Case ${caseId} not found`);
    }

    const claimRef = kase.claimSubmissions[0]?.claimId ?? kase.caseRef;
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const lines = kase.serviceLines.map((line, idx) => {
      const netAed = Number(line.netAed.toString());
      const paymentAmountAed =
        knobs.payRatio <= 0 ? 0 : Math.round(netAed * knobs.payRatio * 100) / 100;
      return {
        activityId: line.activityId,
        code: line.code,
        netAed,
        paymentAmountAed,
        denialCode: knobs.payRatio <= 0 ? knobs.denialCode : undefined,
        adjustmentReason:
          knobs.payRatio > 0 && knobs.payRatio < 1 ? knobs.adjustmentReason ?? 'Contractual adjustment' : knobs.adjustmentReason,
      };
    });

    return {
      claimRef,
      idPayer: kase.payer.payerCode,
      paymentReference: `DEMO-ERA-${suffix}`,
      transactionReference: `DEMO-TXN-${suffix}`,
      dateSettlement: new Date().toISOString().slice(0, 10),
      allowReplay: true,
      submittedActivities: kase.serviceLines.map((line) => ({
        activityId: line.activityId,
        code: line.code,
        netAed: Number(line.netAed.toString()),
      })),
      lines,
    };
  }
}
