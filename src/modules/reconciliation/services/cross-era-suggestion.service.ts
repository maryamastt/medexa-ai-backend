import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CrossEraMatchSuggestionEntity } from '../entities/reconciliation.types';
import { CrossEraSuggestionStatus } from '../enums';
import { CrossEraMatchProposal } from './cross-era-matcher.service';

@Injectable()
export class CrossEraSuggestionService {
  private readonly suggestions = new Map<string, CrossEraMatchSuggestionEntity>();

  storePending(
    reconciliationId: string,
    proposals: CrossEraMatchProposal[],
  ): CrossEraMatchSuggestionEntity[] {
    const stored: CrossEraMatchSuggestionEntity[] = [];
    for (const p of proposals) {
      const row: CrossEraMatchSuggestionEntity = {
        id: randomUUID(),
        reconciliationId,
        remittanceId: p.remittanceId,
        remitLineId: p.remitLineId,
        expectationId: p.expectationId,
        claimId: p.claimId,
        activityId: p.activityId,
        paymentAed: p.paymentAed,
        matchResult: p.matchResult,
        serviceLineId: p.serviceLineId,
        status: CrossEraSuggestionStatus.PENDING,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      this.suggestions.set(row.id, row);
      stored.push(row);
    }
    return stored;
  }

  listPendingForRecon(reconciliationId: string): CrossEraMatchSuggestionEntity[] {
    return Array.from(this.suggestions.values()).filter(
      (s) =>
        s.reconciliationId === reconciliationId &&
        s.status === CrossEraSuggestionStatus.PENDING,
    );
  }

  findById(id: string): CrossEraMatchSuggestionEntity | undefined {
    return this.suggestions.get(id);
  }

  markAccepted(id: string): CrossEraMatchSuggestionEntity | null {
    const row = this.suggestions.get(id);
    if (!row) return null;
    row.status = CrossEraSuggestionStatus.ACCEPTED;
    row.updatedAt = new Date();
    this.suggestions.set(id, row);
    return row;
  }

  markRejected(id: string): CrossEraMatchSuggestionEntity | null {
    const row = this.suggestions.get(id);
    if (!row) return null;
    row.status = CrossEraSuggestionStatus.REJECTED;
    row.updatedAt = new Date();
    this.suggestions.set(id, row);
    return row;
  }

  proposalFromSuggestion(
    suggestion: CrossEraMatchSuggestionEntity,
  ): CrossEraMatchProposal {
    return {
      remittanceId: suggestion.remittanceId,
      remitLineId: suggestion.remitLineId,
      expectationId: suggestion.expectationId,
      claimId: suggestion.claimId,
      activityId: suggestion.activityId,
      paymentAed: suggestion.paymentAed,
      matchResult: suggestion.matchResult,
      serviceLineId: suggestion.serviceLineId,
    };
  }

  clearAll(): void {
    this.suggestions.clear();
  }
}
