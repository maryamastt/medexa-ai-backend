import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { RemittanceIngestDto } from '../dto/ingest-remittance.dto';
import {
  ClaimSubmissionReference,
  ReconciliationEntity,
  RemitLineEntity,
  RemittanceEntity,
} from '../entities/reconciliation.types';
import { InvestigationStatus, ParseStatus, ReconStatus, RemitLineStatus } from '../enums';

export interface IngestOptions {
  tenantId: string;
  claimSubmission: ClaimSubmissionReference;
  allowReplay?: boolean;
  existingTransactionReferences?: Set<string>;
}

export interface IngestResult {
  remittance: RemittanceEntity;
  reconciliation: ReconciliationEntity;
  quarantinedErrors: string[];
}

/**
 * WP-79 Inbound Remittance Ingestion & Schema Quarantine:
 * Ingests Remittance.Advice XML/JSON, prevents duplicate clearinghouse replays,
 * and isolates malformed line rows to quarantine without corrupting downstream matching.
 */
@Injectable()
export class RemittanceIngestService {
  private readonly logger = new Logger(RemittanceIngestService.name);

  ingest(dto: RemittanceIngestDto, options: IngestOptions): IngestResult {
    if (!options.tenantId) {
      throw new BadRequestException('tenantId is required for remittance ingestion.');
    }
    if (!dto.paymentReference) {
      throw new BadRequestException('paymentReference is required.');
    }

    // 1. Transaction Replay Deduplication Check
    if (
      dto.transactionReference &&
      !options.allowReplay &&
      options.existingTransactionReferences?.has(dto.transactionReference)
    ) {
      throw new ConflictException(
        `Remittance transaction '${dto.transactionReference}' was already ingested.`,
      );
    }

    const now = new Date();
    const settlementDate = dto.dateSettlement ? new Date(dto.dateSettlement) : now;
    const remittanceId = `remit-${Date.now()}`;
    const quarantinedErrors: string[] = [];
    const remitLines: RemitLineEntity[] = [];

    // 2. Resilient Line Item Parsing
    for (let idx = 0; idx < dto.lines.length; idx++) {
      const lineDto = dto.lines[idx];
      try {
        const activityId = String(lineDto.activityId ?? '').trim();
        if (!activityId) {
          throw new Error(`Line ${idx + 1}: missing activity_id`);
        }
        const netAed = Number(lineDto.netAed);
        const paymentAmountAed = Number(lineDto.paymentAmountAed);

        if (Number.isNaN(netAed) || Number.isNaN(paymentAmountAed)) {
          throw new Error(
            `Line ${idx + 1} (${activityId}): Net AED or Payment Amount is NaN.`,
          );
        }

        remitLines.push({
          id: `line-${remittanceId}-${idx + 1}`,
          tenantId: options.tenantId,
          remittanceId,
          activityId,
          code: String(lineDto.code ?? '').trim() || 'UNKNOWN',
          netAed: Math.round(netAed * 100) / 100,
          paymentAmountAed: Math.round(paymentAmountAed * 100) / 100,
          denialCodeId: lineDto.denialCode ? String(lineDto.denialCode).trim() : null,
          status: RemitLineStatus.UNMATCHED,
          adjustmentReason: lineDto.adjustmentReason ? String(lineDto.adjustmentReason).trim() : null,
          createdAt: now,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Quarantined unparseable line: ${msg}`);
        quarantinedErrors.push(msg);
      }
    }

    const parseStatus =
      quarantinedErrors.length > 0 ? ParseStatus.QUARANTINED : ParseStatus.PARSED;
    const parseError = quarantinedErrors.length > 0 ? quarantinedErrors.join('; ') : null;

    const remittance: RemittanceEntity = {
      id: remittanceId,
      tenantId: options.tenantId,
      claimSubmissionId: options.claimSubmission.id,
      paymentReference: dto.paymentReference,
      transactionReference: dto.transactionReference ?? null,
      idPayer: dto.idPayer ?? null,
      dateSettlement: settlementDate,
      xmlS3Key: dto.xmlS3Key ?? `era/${dto.paymentReference}.xml`,
      receivedAt: now,
      parseStatus,
      parseError,
      createdAt: now,
      updatedAt: now,
      lines: remitLines,
    };

    const reconciliation: ReconciliationEntity = {
      id: `recon-${remittanceId}`,
      tenantId: options.tenantId,
      caseId: options.claimSubmission.caseId,
      claimId: options.claimSubmission.claimId,
      payerId: options.claimSubmission.payerId,
      billedAed: 0.0,
      paidAed: 0.0,
      varianceAed: 0.0,
      status: ReconStatus.UNMATCHED,
      postedAt: null,
      remittanceId: remittance.id,
      investigationStatus:
        quarantinedErrors.length > 0 ? InvestigationStatus.OPEN : InvestigationStatus.NONE,
      createdAt: now,
      updatedAt: now,
      remittance,
    };

    return {
      remittance,
      reconciliation,
      quarantinedErrors,
    };
  }
}
