import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { EligibilityService } from '../../eligibility/eligibility.service';
import { AuthenticatedUser } from '../../eligibility/eligibility.types';
import { CreateVisitDto } from '../../encounters/dto/create-visit.dto';
import { mapVisit, VisitService } from '../../encounters/visit.service';
import { DEMO_RUN_TENANT_ID, resolveDemoCheckInUserId } from '../demo-run.constants';
import { findDemoProfileByEmiratesId } from '../profiles/demo-patient-profiles';

@Injectable()
export class DemoCheckInService {
  constructor(
    private readonly visits: VisitService,
    private readonly eligibility: EligibilityService,
    private readonly prisma: PrismaService,
  ) {}

  async registerVisit(
    tenantId: string,
    user: AuthenticatedUser,
    input: CreateVisitDto,
    scenario?: string,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    if (tenantId !== DEMO_RUN_TENANT_ID) {
      throw new ForbiddenException('Demo check-in requires the demo tenant');
    }
    if (!findDemoProfileByEmiratesId(input.emiratesId)) {
      throw new ForbiddenException('Emirates ID is not a demo patient');
    }

    const checkInUserId = resolveDemoCheckInUserId(user);
    const result = await this.visits.create(tenantId, checkInUserId, input);
    const data = { ...mapVisit(result.visit), reused: result.reused };

    let eligibilityOperation: unknown = null;
    if (result.visit.coverageId) {
      if (result.reused) {
        const hasCheck = await this.prisma.eligibilityCheck.findFirst({
          where: { tenantId, visitId: result.visit.id, isCurrent: true },
        });
        eligibilityOperation = hasCheck
          ? { ...(await this.eligibility.current(tenantId, result.visit.id)), idempotentReplay: true }
          : await this.eligibility.run(tenantId, result.visit.id, user, scenario);
      } else {
        eligibilityOperation = await this.eligibility.run(tenantId, result.visit.id, user, scenario);
      }
    }

    const outcome =
      eligibilityOperation && typeof eligibilityOperation === 'object' && eligibilityOperation !== null
        ? (eligibilityOperation as { outcome?: unknown }).outcome
        : undefined;

    return {
      statusCode: result.reused ? 200 : 201,
      body: {
        ...data,
        eligibilityOperation,
        ...(outcome ? { eligibilityState: outcome } : {}),
      },
    };
  }
}
