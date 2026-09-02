import { Injectable } from '@nestjs/common';
import {
  ClaimSubmissionStatus,
  DiagnosisType,
  ScrubSeverity,
  type ClaimSubmission,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditEventWriter } from '../../../fhir/services/audit-event.writer';
import { mapDbSeverityToApi } from '../../../common/claim-submission/status-mapping';
import {
  BRVR_REQUIRED_FIX,
  DHA_LICENSE_PATTERN,
  MOCK_BRVR_RULES,
  MOCK_REGISTER_VERSION,
} from '../constants/brvr.constants';
import type { ScrubFindingDto, ScrubResultDto } from '../dto/scrub-result.dto';
import type { CaseAssemblyContext } from './assembly-gates';

type ScrubFindingInternal = {
  eclVrId: string;
  object: string;
  element: string | null;
  message: string;
  severity: ScrubSeverity;
  fix: string | null;
  value: string | null;
};

type ScrubCheck = (
  caseRow: CaseAssemblyContext,
  submission: ClaimSubmission,
  ruleText: string,
) => ScrubFindingInternal[];

const SCRUB_CHECKS: Record<string, ScrubCheck> = {
  'ECL-VR-017': checkEclVr017,
  'ECL-VR-014': checkEclVr014,
  'ECL-VR-043': checkEclVr043,
};

function checkEclVr017(
  caseRow: CaseAssemblyContext,
  _submission: ClaimSubmission,
  ruleText: string,
): ScrubFindingInternal[] {
  const principalCount = caseRow.diagnoses.filter(
    (d) => d.type === DiagnosisType.Principal,
  ).length;
  if (principalCount === 1) return [];
  return [
    {
      eclVrId: 'ECL-VR-017',
      object: 'Diagnosis',
      element: 'Type',
      message: ruleText,
      severity: ScrubSeverity.Blocker,
      fix: BRVR_REQUIRED_FIX['ECL-VR-017'],
      value: String(principalCount),
    },
  ];
}

function checkEclVr014(
  _caseRow: CaseAssemblyContext,
  submission: ClaimSubmission,
  ruleText: string,
): ScrubFindingInternal[] {
  const gross = Number(submission.grossAed.toString());
  const required = Number(submission.patientShareAed.toString()) + Number(submission.netAed.toString());
  if (gross >= required) return [];
  return [
    {
      eclVrId: 'ECL-VR-014',
      object: 'Claim',
      element: 'Gross',
      message: ruleText,
      severity: ScrubSeverity.Blocker,
      fix: BRVR_REQUIRED_FIX['ECL-VR-014'],
      value: gross.toFixed(2),
    },
  ];
}

function checkEclVr043(
  caseRow: CaseAssemblyContext,
  _submission: ClaimSubmission,
  ruleText: string,
): ScrubFindingInternal[] {
  const findings: ScrubFindingInternal[] = [];
  for (const line of caseRow.serviceLines) {
    const clinicianId = (line.clinicianId ?? '').trim();
    if (DHA_LICENSE_PATTERN.test(clinicianId)) continue;
    findings.push({
      eclVrId: 'ECL-VR-043',
      object: 'Activity',
      element: 'Clinician',
      message: ruleText,
      severity: ScrubSeverity.Blocker,
      fix: BRVR_REQUIRED_FIX['ECL-VR-043'],
      value: null,
    });
  }
  return findings;
}

@Injectable()
export class BrvrScrubService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditEventWriter,
  ) {}

  /** Seed mock BRVR rules (ledger item #2). Official `local=false` rows are never overwritten. */
  async ensureMockBrvrRules(): Promise<void> {
    for (const rule of MOCK_BRVR_RULES) {
      const existing = await this.prisma.brvrRule.findUnique({ where: { eclVrId: rule.eclVrId } });
      if (existing && !existing.local) continue;
      await this.prisma.brvrRule.upsert({
        where: { eclVrId: rule.eclVrId },
        create: {
          eclVrId: rule.eclVrId,
          object: rule.object,
          element: rule.element,
          rule: rule.rule,
          transactions: rule.transactions,
          local: rule.local,
        },
        update: {},
      });
    }
  }

  async runScrub(
    submissionId: string,
    actor = 'system',
  ): Promise<ScrubResultDto> {
    await this.ensureMockBrvrRules();

    const submission = await this.prisma.claimSubmission.findUniqueOrThrow({
      where: { id: submissionId },
    });

    const caseRow = await this.loadCaseContext(submission.caseId);
    const activeRules = await this.prisma.brvrRule.findMany({
      where: { eclVrId: { in: Object.keys(SCRUB_CHECKS) } },
    });

    const findings: ScrubFindingInternal[] = [];
    for (const rule of activeRules) {
      const check = SCRUB_CHECKS[rule.eclVrId];
      if (!check) continue;
      findings.push(...check(caseRow, submission, rule.rule));
    }

    await this.prisma.$transaction(async (tx) => {
      const staleWhere: Prisma.ScrubFindingWhereInput = {
        claimSubmissionId: submission.id,
      };
      if (submission.submittedAt) {
        staleWhere.createdAt = { lte: submission.submittedAt };
      }
      await tx.scrubFinding.deleteMany({ where: staleWhere });

      if (findings.length) {
        await tx.scrubFinding.createMany({
          data: findings.map((f) => ({
            tenantId: submission.tenantId,
            claimSubmissionId: submission.id,
            brvrRuleId: f.eclVrId,
            object: f.object,
            element: f.element,
            message: f.message,
            severity: f.severity,
            fix: f.fix,
          })),
        });
      }

      await tx.claimSubmission.update({
        where: { id: submission.id },
        data: { scrubFlags: findings.length },
      });
    });

    const blockers = findings.filter((f) => f.severity === ScrubSeverity.Blocker);
    try {
      await this.auditWriter.append({
        tenantId: submission.tenantId,
        caseId: submission.caseId,
        action: blockers.length ? 'CLAIM_SCRUB_BLOCKED' : 'CLAIM_SCRUB_PASSED',
        actor,
        detail: `claim_submission ${submission.id} scrub: ${blockers.length} blocker(s), ${
          findings.length - blockers.length
        } warning(s)`,
      });
    } catch {
      // audit must not break scrub
    }

    return this.toScrubResult(findings);
  }

  private toScrubResult(findings: ScrubFindingInternal[]): ScrubResultDto {
    const blockers = findings.filter((f) => f.severity === ScrubSeverity.Blocker);
    const warnings = findings.filter((f) => f.severity === ScrubSeverity.Warning);
    const asDto = (f: ScrubFindingInternal): ScrubFindingDto => ({
      ruleId: f.eclVrId,
      severity: mapDbSeverityToApi(f.severity),
      field: f.element ? `${f.object}.${f.element}` : f.object,
      message: f.message,
      requiredFix: f.fix,
      value: f.value,
    });
    return {
      passed: blockers.length === 0,
      blockers: blockers.map(asDto),
      warnings: warnings.map(asDto),
      registerVersion: MOCK_REGISTER_VERSION,
      scrubbedAt: new Date().toISOString(),
    };
  }

  private async loadCaseContext(caseId: string): Promise<CaseAssemblyContext> {
    return this.prisma.case.findUniqueOrThrow({
      where: { id: caseId },
      include: {
        payer: true,
        coverage: { include: { tpa: true } },
        visit: true,
        diagnoses: true,
        serviceLines: true,
        documentationQueries: true,
      },
    });
  }
}
