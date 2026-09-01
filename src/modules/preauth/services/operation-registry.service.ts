import { Injectable } from '@nestjs/common';
import type { OperationStatus } from '../../../common/contracts/api-objects';

interface StoredOperation {
  tenantId: string;
  serviceOrderId: string;
  operation: OperationStatus;
  result?: Record<string, unknown>;
  error?: { message: string; code?: string };
  expiresAt: number;
}

const TTL_MS = 60 * 60 * 1000;

/**
 * In-process operation store for synchronous pre-auth commands.
 *
 * Assessment completes inside the request; this registry exists so clients
 * written against the async polling contract (202 + GET operation) work
 * without a Step Functions round-trip.
 */
@Injectable()
export class OperationRegistryService {
  private readonly store = new Map<string, StoredOperation>();

  put(input: {
    operationId: string;
    tenantId: string;
    serviceOrderId: string;
    operation: OperationStatus;
    result?: Record<string, unknown>;
    error?: { message: string; code?: string };
  }): void {
    this.prune();
    this.store.set(input.operationId, {
      tenantId: input.tenantId,
      serviceOrderId: input.serviceOrderId,
      operation: input.operation,
      result: input.result,
      error: input.error,
      expiresAt: Date.now() + TTL_MS,
    });
  }

  get(tenantId: string, operationId: string): StoredOperation | null {
    this.prune();
    const row = this.store.get(operationId);
    if (!row || row.tenantId !== tenantId) return null;
    return row;
  }

  private prune(): void {
    const now = Date.now();
    for (const [key, value] of this.store) {
      if (value.expiresAt <= now) this.store.delete(key);
    }
  }
}
