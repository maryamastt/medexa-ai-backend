import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RemittanceIngestDto, PlbAdjustmentIngestDto } from '../dto/ingest-remittance.dto';
import {
  ClaimSubmissionReference,
  PlbAdjustmentEntity,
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
    const paymentReference =
      dto.paymentReference ?? dto.payment_reference ?? dto.remittance_number;
    const claimRef = dto.claimRef ?? dto.claim_ref ?? dto.claim_id;
    const transactionReference =
      dto.transactionReference ?? dto.transaction_reference;
    const allowReplay = dto.allowReplay ?? dto.allow_replay ?? options.allowReplay;
    const dateSettlement =
      dto.dateSettlement ?? dto.date_settlement ?? dto.paid_at;
    const idPayer = dto.idPayer ?? dto.id_payer;

    if (!paymentReference) {
      throw new BadRequestException('paymentReference is required.');
    }

    // 1. Transaction Replay Deduplication Check
    if (
      transactionReference &&
      !allowReplay &&
      options.existingTransactionReferences?.has(transactionReference)
    ) {
      throw new ConflictException(
        `Remittance transaction '${transactionReference}' was already ingested.`,
      );
    }

    const now = new Date();
    const settlementDate = dateSettlement ? new Date(dateSettlement) : now;
    const remittanceId = randomUUID();
    const quarantinedErrors: string[] = [];
    const remitLines: RemitLineEntity[] = [];

    const lines = dto.lines ?? [];
    const plbRaw = dto.plbAdjustments ?? dto.plb_adjustments ?? [];
    const plbAdjustments: PlbAdjustmentEntity[] = plbRaw
      .map((p: PlbAdjustmentIngestDto) => {
        const amount = Number(p.amountAed ?? p.amount_aed);
        if (Number.isNaN(amount)) return null;
        return {
          reason: String(p.reason ?? '').trim(),
          reference: p.reference ? String(p.reference).trim() : null,
          amountAed: Math.round(amount * 100) / 100,
          claimRef: (p.claimRef ?? p.claim_ref)
            ? String(p.claimRef ?? p.claim_ref).trim()
            : null,
        };
      })
      .filter(Boolean) as PlbAdjustmentEntity[];

    // 2. Resilient Line Item Parsing
    for (let idx = 0; idx < lines.length; idx++) {
      const lineDto: any = lines[idx];
      try {
        const activityId = String(
          lineDto.activityId ?? lineDto.activity_id ?? '',
        ).trim();
        if (!activityId) {
          throw new Error(`Line ${idx + 1}: missing activity_id`);
        }
        const netAed = Number(
          lineDto.netAed ?? lineDto.net_aed ?? lineDto.billed_amount,
        );
        const paymentAmountAed = Number(
          lineDto.paymentAmountAed ??
            lineDto.payment_amount_aed ??
            lineDto.paid_amount,
        );

        if (Number.isNaN(netAed) || Number.isNaN(paymentAmountAed)) {
          throw new Error(
            `Line ${idx + 1} (${activityId}): Net AED or Payment Amount is NaN.`,
          );
        }

        const denialCode = lineDto.denialCode ?? lineDto.denial_code;
        const adjustmentReason =
          lineDto.adjustmentReason ?? lineDto.adjustment_reason;

        remitLines.push({
          id: randomUUID(),
          tenantId: options.tenantId,
          remittanceId,
          activityId,
          code:
            String(lineDto.code ?? lineDto.cpt_code ?? '').trim() || 'UNKNOWN',
          netAed: Math.round(netAed * 100) / 100,
          paymentAmountAed: Math.round(paymentAmountAed * 100) / 100,
          denialCodeId: denialCode ? String(denialCode).trim() : null,
          status: RemitLineStatus.UNMATCHED,
          adjustmentReason: adjustmentReason ? String(adjustmentReason).trim() : null,
          varianceAed: Math.round((netAed - paymentAmountAed) * 100) / 100,
          start: lineDto.start ?? lineDto.Start ?? null,
          type: lineDto.type ?? lineDto.Type ?? null,
          quantity:
            lineDto.quantity != null || lineDto.Quantity != null
              ? Number(lineDto.quantity ?? lineDto.Quantity)
              : null,
          clinician: lineDto.clinician ?? lineDto.Clinician ?? null,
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
      paymentReference,
      transactionReference: transactionReference ?? null,
      idPayer: idPayer ?? null,
      dateSettlement: settlementDate,
      xmlS3Key: dto.xmlS3Key ?? dto.xml_s3_key ?? `era/${paymentReference}.xml`,
      receivedAt: now,
      parseStatus,
      parseError,
      createdAt: now,
      updatedAt: now,
      lines: remitLines,
      plbAdjustments: plbAdjustments.length > 0 ? plbAdjustments : undefined,
    };

    const reconciliation: ReconciliationEntity = {
      id: randomUUID(),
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
