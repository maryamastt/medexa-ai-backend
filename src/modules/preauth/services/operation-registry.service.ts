import { Injectable } from '@nestjs/common';
import type { OperationStatus } from '../../../common/contracts/api-objects';
import {
  PreauthOperationService,
  type PreauthOperationLookup,
} from './preauth-operation.service';

/**
 * Facade over {@link PreauthOperationService} for backward-compatible injection.
 */
@Injectable()
export class OperationRegistryService {
  constructor(private readonly operations: PreauthOperationService) {}

  async get(
    tenantId: string,
    operationId: string,
  ): Promise<PreauthOperationLookup | null> {
    return this.operations.find(tenantId, operationId);
  }

  put(input: {
    operationId: string;
    tenantId: string;
    serviceOrderId: string;
    operation: OperationStatus;
    result?: Record<string, unknown>;
    error?: { message: string; code?: string };
    idempotencyKey?: string | null;
  }): void {
    this.operations.putTerminal({
      ...input,
      command: 'preauth.assess',
    });
  }
}
