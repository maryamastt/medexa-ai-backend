import { Injectable, Optional } from '@nestjs/common';
import { evaluateCondition } from '../../../infrastructure/rules-engine/condition-evaluator';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { AuthRequirement } from '../../rules/constants/rule-enums';
import type { PolicyLookupResult } from '../domain/merge-assessment';

/**
 * WP-62 — PriorAuthPolicy lookup.
 * Prefer exact payer match; fall back to empty-string payer (global default).
 */
@Injectable()
export class PolicyLookupService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async lookup(
    payer: string | null | undefined,
    serviceCode: string,
    asOf?: Date,
  ): Promise<PolicyLookupResult> {
    if (!this.prisma?.enabled) {
      return {
        requirement: AuthRequirement.UNABLE_TO_DETERMINE,
        requiredDocs: [],
        found: false,
      };
    }

    const asOfDate = asOf ?? new Date();

    let payerCode = '';
    if (payer) {
      const payerRecord = await this.prisma.raw.payer.findFirst({
        where: {
          OR: [
            { payerCode: payer },
            { name: payer },
            { id: payer.length === 36 ? payer : undefined }
          ],
          active: true,
          deletedAt: null
        }
      });
      if (payerRecord) {
         payerCode = payerRecord.payerCode;
      } else {
         payerCode = this.normalizePayer(payer);
      }
    }

    const policies = await this.prisma.raw.priorAuthPolicy.findMany({
      where: {
        deletedAt: null,
        serviceCode,
        status: 'ACTIVE',
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: asOfDate } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOfDate } }] }
        ]
      },
    });

    const exactMatches = policies.filter(p => p.payer === payerCode && payerCode !== '');
    const defaultMatches = policies.filter(p => p.payer === '');

    if (exactMatches.length > 1) {
      throw new Error(`Multiple active policies found for payer ${payerCode} and service ${serviceCode}`);
    }
    if (exactMatches.length === 0 && defaultMatches.length > 1) {
      throw new Error(`Multiple active global fallback policies found for service ${serviceCode}`);
    }

    const row = exactMatches[0] ?? defaultMatches[0];

    if (!row) {
      return {
        requirement: AuthRequirement.UNABLE_TO_DETERMINE,
        requiredDocs: [],
        found: false,
      };
    }

    const requiredDocs = Array.isArray(row.requiredDocs)
      ? (row.requiredDocs as unknown[]).map(String)
      : [];

    return {
      requirement: row.requirement,
      policyId: row.id,
      policyRef: row.policyRef,
      condition: row.condition,
      conditionEffect: row.conditionEffect as 'REQUIRES' | 'EXEMPTS' | null,
      manualVerificationContact: row.manualVerificationContact,
      requiredDocs,
      found: true,
    };
  }

  private normalizePayer(payer: string | null | undefined): string {
    if (!payer) return '';
    return payer
      .toLowerCase()
      .replace(/\b(inc|llc|ltd|corp|corporation|company|co)\b\.?/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  }

  /** Evaluate optional policy.condition against clinical facts. */
  evaluatePolicyCondition(
    condition: string | null | undefined,
    facts: Record<string, unknown>,
  ): { ok: boolean; failed: boolean; skipped: boolean } {
    if (!condition?.trim()) {
      return { ok: true, failed: false, skipped: true };
    }
    try {
      const fired = evaluateCondition(condition, facts);
      // Condition means "MN criteria for coverage" — if false, policy gate fails.
      return { ok: fired, failed: !fired, skipped: false };
    } catch {
      return { ok: false, failed: true, skipped: false };
    }
  }
}
