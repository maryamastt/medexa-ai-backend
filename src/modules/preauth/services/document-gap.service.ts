import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { DocumentState } from '../../rules/constants/rule-enums';
import { DocumentKind } from '../constants/preauth-enums';
import type { RuleCitation } from '../../../common/contracts/api-objects';

export interface RequiredDocSpec {
  label: string;
  kind?: string;
  requiredBy?: RuleCitation | null;
}

/**
 * DocumentRequirement gap analysis — upserts rows from policy + rule handling.
 */
@Injectable()
export class DocumentGapService {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  async syncRequirements(
    tenantId: string,
    authorizationRequestId: string,
    specs: RequiredDocSpec[],
    actor: string,
    existingAuthId?: string,
    /** When RELEASED, policy-required docs not already on file count as provided. */
    releaseState?: string,
  ): Promise<{ missing: number; total: number; rows: Array<{ label: string; kind: string; state: string }> }> {
    if (!this.prisma?.enabled) {
      return { missing: specs.length, total: specs.length, rows: [] };
    }

    const searchAuthId = existingAuthId ?? authorizationRequestId;
    const existing = await this.prisma.db.documentRequirement.findMany({
      where: { authorizationRequestId: searchAuthId, tenantId, deletedAt: null },
    });
    const byLabel = new Map(existing.map((e) => [e.label.toLowerCase(), e]));

    const rows: Array<{ label: string; kind: string; state: string }> = [];

    for (const spec of specs) {
      const kind = spec.kind ?? inferKind(spec.label);
      const key = spec.label.toLowerCase();
      const prev = byLabel.get(key);
      if (prev) {
        rows.push({ label: prev.label, kind: prev.kind, state: prev.state });
        continue;
      }
      const state =
        releaseState === 'RELEASED'
          ? DocumentState.PROVIDED
          : DocumentState.MISSING;
      const created = await this.prisma.db.documentRequirement.create({
        data: {
          tenantId,
          authorizationRequestId,
          label: spec.label,
          kind,
          state,
          requiredBy: (spec.requiredBy ?? null) as object | undefined,
          createdBy: actor,
          updatedBy: actor,
        },
      });
      rows.push({ label: created.label, kind: created.kind, state: created.state });
    }

    const missing = rows.filter((r) => r.state !== DocumentState.PROVIDED).length;
    return { missing, total: rows.length, rows };
  }

  buildSpecsFromPolicyAndRules(
    policyDocs: string[],
    ruleHandlings: Array<{ handling: string; citation?: RuleCitation | null }>,
  ): RequiredDocSpec[] {
    const specs: RequiredDocSpec[] = [];
    const seen = new Set<string>();

    for (const label of policyDocs) {
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      specs.push({ label, kind: inferKind(label) });
    }

    for (const r of ruleHandlings) {
      const extracted = extractDocHints(r.handling);
      for (const label of extracted) {
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        specs.push({ label, kind: inferKind(label), requiredBy: r.citation ?? null });
      }
    }

    return specs;
  }
}

function inferKind(label: string): string {
  const l = label.toLowerCase();
  if (l.includes('mri') || l.includes('ct') || l.includes('imaging') || l.includes('x-ray') || l.includes('xray')) {
    return DocumentKind.IMAGING;
  }
  if (l.includes('lab') || l.includes('blood')) return DocumentKind.LAB;
  if (l.includes('referral')) return DocumentKind.REFERRAL;
  if (l.includes('report') || l.includes('note') || l.includes('history')) {
    return DocumentKind.CLINICAL_NOTE;
  }
  return DocumentKind.OTHER;
}

function extractDocHints(handling: string): string[] {
  const hints: string[] = [];
  const lower = handling.toLowerCase();
  if (lower.includes('medical report') || lower.includes('detailed medical')) {
    hints.push('Detailed medical report');
  }
  if (lower.includes('progress report')) hints.push('Progress report');
  if (lower.includes('referral')) hints.push('Specialist referral');
  if (lower.includes('mri')) hints.push('MRI report');
  if (lower.includes('x-ray') || lower.includes('xray') || lower.includes('radiograph')) {
    hints.push('Plain X-ray report');
  }
  if (lower.includes('ultrasound')) hints.push('Ultrasound report');
  return hints;
}
