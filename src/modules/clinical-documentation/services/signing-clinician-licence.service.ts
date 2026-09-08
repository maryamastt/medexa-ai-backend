import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { DHA_LICENSE_PATTERN } from '../../claim-submission/constants/brvr.constants';

/**
 * WP-171 — resolve the signing clinician's DHA licence at signature time.
 *
 * Authoritative sources (repository evidence):
 * - AppUser.dhaLicenceId — clinician identity bound to the authenticated AppUser row.
 * - Encounter.clinicianId — attending clinician DHA licence on the legal encounter
 *   (LLD §3.3.3, FHIR CLINICIAN_ID, encounters API `clinician` / serviceLine.clinicianLicenceId).
 *
 * Both must match so another clinician's encounter licence cannot be signed.
 */
@Injectable()
export class SigningClinicianLicenceService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveForSigning(
    tenantId: string,
    signerUserId: string,
    encounterClinicianId: string,
  ): Promise<string> {
    const user = await this.prisma.appUser.findFirst({
      where: { id: signerUserId, tenantId, deletedAt: null, status: 'ACTIVE' },
      select: { id: true, dhaLicenceId: true },
    });
    if (!user) {
      throw new NotFoundException(`Signing clinician ${signerUserId} not found.`);
    }

    const signerLicenceId = user.dhaLicenceId?.trim() ?? '';
    if (!DHA_LICENSE_PATTERN.test(signerLicenceId)) {
      throw new BadRequestException('Signing clinician DHA licence is missing or invalid.');
    }

    const encounterLicence = encounterClinicianId.trim();
    if (!DHA_LICENSE_PATTERN.test(encounterLicence)) {
      throw new BadRequestException('Encounter attending clinician DHA licence is missing or invalid.');
    }

    if (signerLicenceId !== encounterLicence) {
      throw new ForbiddenException(
        'Signing clinician licence does not match the encounter attending clinician licence.',
      );
    }

    return signerLicenceId;
  }

  async isLicenceAvailable(
    tenantId: string,
    signerUserId: string,
    encounterClinicianId: string,
  ): Promise<boolean> {
    try {
      await this.resolveForSigning(tenantId, signerUserId, encounterClinicianId);
      return true;
    } catch {
      return false;
    }
  }
}
