import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';

export type TerminologyType =
  | 'ICD10CM'
  | 'CPT'
  | 'DDC'
  | 'IR_DRG'
  | 'PAYER'
  | 'FACILITY'
  | 'CLINICIAN'
  | 'DENIAL_CODE';

export type TerminologyResolution =
  | {
      mapped: true;
      type: TerminologyType;
      originalCode: string;
      canonicalId: string;
      canonicalCode: string;
      display: string;
      source: string;
    }
  | {
      mapped: false;
      type: TerminologyType;
      originalCode: string;
      normalizedCode: string;
      reason: 'UNMAPPED' | 'TENANT_REQUIRED';
    };

export type TerminologyContext = { tenantId?: string };

/** WP-27 deterministic dictionary/registry resolution; never fuzzy-matches. */
@Injectable()
export class TerminologyMappingService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(
    type: TerminologyType,
    code: string,
    context: TerminologyContext = {},
  ): Promise<TerminologyResolution> {
    const originalCode = code ?? '';
    const trimmedCode = originalCode.trim();
    const normalizedCode = type === 'CLINICIAN' ? trimmedCode : trimmedCode.toUpperCase();
    if (!normalizedCode) return { mapped: false, type, originalCode, normalizedCode, reason: 'UNMAPPED' };
    if ((type === 'FACILITY' || type === 'CLINICIAN') && !context.tenantId) {
      return { mapped: false, type, originalCode, normalizedCode, reason: 'TENANT_REQUIRED' };
    }

    if (type === 'ICD10CM') {
      const row = await this.prisma.dictIcd10cm.findFirst({ where: { code: normalizedCode, active: true } });
      return row
        ? this.mapped(type, originalCode, row.code, row.code, row.description, 'dict_icd10cm')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'CPT') {
      const row = await this.prisma.dictCpt.findFirst({ where: { code: normalizedCode, active: true } });
      return row
        ? this.mapped(type, originalCode, row.code, row.code, row.description, 'dict_cpt')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'DDC') {
      const row = await this.prisma.dictDdc.findFirst({ where: { code: normalizedCode, active: true } });
      return row
        ? this.mapped(type, originalCode, row.code, row.code, row.description, 'dict_ddc')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'IR_DRG') {
      const row = await this.prisma.dictIrdrg.findFirst({ where: { code: normalizedCode, active: true } });
      return row
        ? this.mapped(type, originalCode, row.code, row.code, row.description, 'dict_irdrg')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'PAYER') {
      const row = await this.prisma.payer.findFirst({
        where: { payerCode: normalizedCode, active: true, deletedAt: null },
      });
      return row
        ? this.mapped(type, originalCode, row.id, row.payerCode, row.name, 'payer')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'FACILITY') {
      const row = await this.prisma.facility.findFirst({
        where: { tenantId: context.tenantId!, code: normalizedCode, active: true },
      });
      return row
        ? this.mapped(type, originalCode, row.id, row.code, row.name, 'facility')
        : this.unmapped(type, originalCode, normalizedCode);
    }
    if (type === 'CLINICIAN') {
      const identifiers: Array<Record<string, string>> = [
        { cognitoSub: trimmedCode },
        { email: trimmedCode.toLowerCase() },
      ];
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trimmedCode)) {
        identifiers.push({ id: trimmedCode });
      }
      const row = await this.prisma.appUser.findFirst({
        where: {
          tenantId: context.tenantId!,
          deletedAt: null,
          status: 'ACTIVE',
          OR: identifiers,
        },
      });
      return row
        ? this.mapped(type, originalCode, row.id, trimmedCode, row.displayName, 'app_user')
        : this.unmapped(type, originalCode, normalizedCode);
    }

    const row = await this.prisma.denialCode.findUnique({ where: { code: normalizedCode } });
    const today = new Date();
    const effective =
      row &&
      (!row.effectiveFrom || row.effectiveFrom <= today) &&
      (!row.effectiveTo || row.effectiveTo >= today);
    return effective
      ? this.mapped(type, originalCode, row.code, row.code, row.description, 'denial_code')
      : this.unmapped(type, originalCode, normalizedCode);
  }

  private mapped(
    type: TerminologyType,
    originalCode: string,
    canonicalId: string,
    canonicalCode: string,
    display: string,
    source: string,
  ): TerminologyResolution {
    return { mapped: true, type, originalCode, canonicalId, canonicalCode, display, source };
  }

  private unmapped(
    type: TerminologyType,
    originalCode: string,
    normalizedCode: string,
  ): TerminologyResolution {
    return { mapped: false, type, originalCode, normalizedCode, reason: 'UNMAPPED' };
  }
}
