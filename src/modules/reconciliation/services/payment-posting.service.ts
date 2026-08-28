import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { CaseReference, ReconciliationEntity } from '../entities/reconciliation.types';
import { InvestigationStatus, PaymentStatus, ReconStatus } from '../enums';
import { ExceptionGateService } from './exception-gate.service';

export interface PostPaymentInput {
  reconciliation: ReconciliationEntity;
  caseRef: CaseReference;
  reviewerId?: string;
  note?: string;
  openExceptionCount?: number;
}

export interface PostPaymentResult {
  updatedReconciliation: ReconciliationEntity;
  updatedCase: CaseReference;
  newPaymentStatus: PaymentStatus;
  postedAt: Date;
  auditPayload: Record<string, unknown>;
  alreadyPosted: boolean;
}

/**
 * WP-83 Idempotent Payment Posting & Axis 5 Ledger Mutation:
 * Posts settled funds, enforces the WP-86 hard investigation gate,
 * and derives the target Case.payment_status (Paid, PartiallyPaid, Denied).
 */
@Injectable()
export class PaymentPostingService {
  private readonly logger = new Logger(PaymentPostingService.name);

  constructor(private readonly exceptionGate: ExceptionGateService) {}

  postPayment(input: PostPaymentInput): PostPaymentResult {
    // 1. Idempotency Check: Don't re-post if already finalized
    if (input.reconciliation.postedAt) {
      this.logger.log(`Payment already posted on ${input.reconciliation.postedAt.toISOString()}`);
      return {
        updatedReconciliation: input.reconciliation,
        updatedCase: input.caseRef,
        newPaymentStatus: input.caseRef.paymentStatus,
        postedAt: input.reconciliation.postedAt,
        auditPayload: {},
        alreadyPosted: true,
      };
    }

    // 2. WP-86 Hard Investigation Gate
    this.exceptionGate.assertGateCleared(
      input.reconciliation,
      input.openExceptionCount ?? 0,
    );

    const now = new Date();

    // 3. Derive Target 5-Axis PaymentStatus
    let targetPaymentStatus: PaymentStatus;
    if (input.reconciliation.status === ReconStatus.MATCHED) {
      targetPaymentStatus = PaymentStatus.PAID;
    } else if (input.reconciliation.paidAed > 0) {
      targetPaymentStatus = PaymentStatus.PARTIALLY_PAID;
    } else {
      targetPaymentStatus = PaymentStatus.DENIED;
    }

    // 4. Mutate State
    const updatedReconciliation: ReconciliationEntity = {
      ...input.reconciliation,
      postedAt: now,
      updatedAt: now,
    };

    const updatedCase: CaseReference = {
      ...input.caseRef,
      paymentStatus: targetPaymentStatus,
    };

    // 5. Construct Audit Payload
    const auditPayload = {
      tenantId: input.reconciliation.tenantId,
      caseId: input.caseRef.id,
      claimId: input.reconciliation.claimId,
      actor: input.reviewerId ?? 'system:reconciliation-agent',
      action: 'PAYMENT_POSTED',
      detail: `Payment posted for claim ${input.reconciliation.claimId}. Billed: ${input.reconciliation.billedAed} AED, Paid: ${input.reconciliation.paidAed} AED. Status transitioned to ${targetPaymentStatus}.`,
      notes: input.note ?? '',
      timestamp: now.toISOString(),
    };

    return {
      updatedReconciliation,
      updatedCase,
      newPaymentStatus: targetPaymentStatus,
      postedAt: now,
      auditPayload,
      alreadyPosted: false,
    };
  }
}
