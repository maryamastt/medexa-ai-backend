import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { isUuid } from '../../../common/tenancy/tenant-context';
import { ReconInvalidStateTransitionError } from '../errors/recon.errors';
import {
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  ServiceLineReference,
} from '../entities/reconciliation.types';
import {
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  SubmissionStatus,
} from '../enums';

export interface ScanExceptionsInput {
  reconciliation: ReconciliationEntity;
  remitLines: RemitLineEntity[];
  submittedServiceLines: ServiceLineReference[];
  existingExceptions?: ReconExceptionEntity[];
  parseErrors?: string[];
  submissionStatus?: SubmissionStatus;
}

export interface ScanExceptionsResult {
  newExceptions: ReconExceptionEntity[];
  totalOpenCount: number;
  investigationStatus: InvestigationStatus;
}

export interface ResolveExceptionInput {
  exception: ReconExceptionEntity;
  resolutionKind: ReconExceptionResolutionKind;
  notes?: string;
  resolvedById?: string;
  allExceptionsForRecon: ReconExceptionEntity[];
}

export interface ResolveExceptionResult {
  resolvedException: ReconExceptionEntity;
  remainingOpenCount: number;
  updatedInvestigationStatus: InvestigationStatus;
}

/**
 * WP-86 Unmatched Exception Investigation Worklist & Hard Gate:
 * Enforces a hard block on payment posting and variance flagging while
 * any line-level or file-level exception remains Open.
 */
@Injectable()
export class ExceptionGateService {
  private readonly logger = new Logger(ExceptionGateService.name);

  /**
   * Scans for ExtraRemitLine, MissingRemitLine, and ParseFailure anomalies.
   */
  scanExceptions(input: ScanExceptionsInput): ScanExceptionsResult {
    const existing = input.existingExceptions ?? [];
    const newExceptions: ReconExceptionEntity[] = [];

    // Dedup helper
    const isAlreadyTracked = (kind: ReconExceptionKind, activityId: string): boolean => {
      // Idempotent dedup keys on (kind, activity_id) across ALL statuses so a resolved
      // finding is not resurrected on the next rollup.
      return existing.some((ex) => ex.kind === kind && ex.activityId === activityId);
    };

    // 1. ExtraRemitLine: ERA lines that did not correlate to any ServiceLine
    for (const rLine of input.remitLines) {
      if (rLine.serviceLineId) continue;
      if (!rLine.activityId) continue;
      if (!isAlreadyTracked(ReconExceptionKind.EXTRA_REMIT_LINE, rLine.activityId)) {
        newExceptions.push({
          id: randomUUID(),
          tenantId: input.reconciliation.tenantId,
          reconciliationId: input.reconciliation.id,
          kind: ReconExceptionKind.EXTRA_REMIT_LINE,
          activityId: rLine.activityId,
          remitLineId: rLine.id,
          serviceLineId: null,
          status: ReconExceptionStatus.OPEN,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }

    // 2. MissingRemitLine: billed activities the ERA never mentioned
    // Missing remit lines only when the claim is already Acknowledged.
    if (input.submissionStatus !== SubmissionStatus.ACKNOWLEDGED) {
      // skip missing-line scan
    } else {
      const receivedActivityIds = new Set(input.remitLines.map((l) => String(l.activityId).trim()));
      const correlatedBilledActivityIds = new Set(
        input.remitLines
          .filter((l) => l.serviceLineId)
          .map((l) => {
            const sl = input.submittedServiceLines.find((s) => s.id === l.serviceLineId);
            return sl ? String(sl.activityId).trim() : null;
          })
          .filter((id): id is string => Boolean(id)),
      );
      for (const sLine of input.submittedServiceLines) {
        const sActId = String(sLine.activityId).trim();
        if (!sActId || receivedActivityIds.has(sActId)) continue;
        if (correlatedBilledActivityIds.has(sActId)) continue;
        if (!isAlreadyTracked(ReconExceptionKind.MISSING_REMIT_LINE, sActId)) {
          newExceptions.push({
            id: randomUUID(),
            tenantId: input.reconciliation.tenantId,
            reconciliationId: input.reconciliation.id,
            kind: ReconExceptionKind.MISSING_REMIT_LINE,
            activityId: sActId,
            remitLineId: null,
            serviceLineId: isUuid(sLine.id) ? sLine.id : null,
            status: ReconExceptionStatus.OPEN,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        }
      }
    }

    // 3. ParseFailure: malformed lines quarantined during ingest
    if (input.parseErrors && input.parseErrors.length > 0) {
      for (let i = 0; i < input.parseErrors.length; i++) {
        const errorDesc = input.parseErrors[i];
        const parseKey = `parse:${i}:${errorDesc}`;
        if (isAlreadyTracked(ReconExceptionKind.PARSE_FAILURE, parseKey)) continue;
        newExceptions.push({
          id: randomUUID(),
          tenantId: input.reconciliation.tenantId,
          reconciliationId: input.reconciliation.id,
          kind: ReconExceptionKind.PARSE_FAILURE,
          activityId: parseKey,
          remitLineId: null,
          serviceLineId: null,
          status: ReconExceptionStatus.OPEN,
          resolutionNotes: errorDesc,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }

    const openExistingCount = existing.filter((e) => e.status === ReconExceptionStatus.OPEN).length;
    const totalOpenCount = openExistingCount + newExceptions.length;

    const investigationStatus =
      totalOpenCount > 0
        ? InvestigationStatus.OPEN
        : existing.length > 0
          ? InvestigationStatus.RESOLVED
          : InvestigationStatus.NONE;

    return {
      newExceptions,
      totalOpenCount,
      investigationStatus,
    };
  }

  /**
   * Resolves a discrete exception and updates the parent investigation gate.
   */
  resolveException(input: ResolveExceptionInput): ResolveExceptionResult {
    const now = new Date();
    const resolvedException: ReconExceptionEntity = {
      ...input.exception,
      status: ReconExceptionStatus.RESOLVED,
      resolutionKind: input.resolutionKind,
      resolutionNotes: input.notes ?? input.exception.resolutionNotes,
      resolvedById: input.resolvedById ?? null,
      resolvedAt: now,
      updatedAt: now,
    };

    // Check remaining open exceptions
    const remainingOpen = input.allExceptionsForRecon.filter(
      (e) => e.id !== input.exception.id && e.status === ReconExceptionStatus.OPEN,
    );

    const updatedInvestigationStatus =
      remainingOpen.length === 0 ? InvestigationStatus.RESOLVED : InvestigationStatus.OPEN;

    return {
      resolvedException,
      remainingOpenCount: remainingOpen.length,
      updatedInvestigationStatus,
    };
  }

  /**
   * Asserts the WP-86 investigation gate is cleared before allowing payment posting or variance flagging.
   */
  assertGateCleared(reconciliation: ReconciliationEntity, openExceptionCount = 0): void {
    if (reconciliation.dataIssueFlag) {
      throw new ReconInvalidStateTransitionError(
        `Action blocked: Reconciliation ${reconciliation.id} has an ERA/remittance data issue hold.`,
      );
    }
    if (
      reconciliation.investigationStatus === InvestigationStatus.OPEN ||
      openExceptionCount > 0
    ) {
      throw new ReconInvalidStateTransitionError(
        `Action blocked by WP-86 Investigation Gate: Reconciliation ${reconciliation.id} has open unmatched exceptions.`,
      );
    }
  }
}
