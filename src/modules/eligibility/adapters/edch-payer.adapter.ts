import { Injectable } from '@nestjs/common';
import { PayerAdapter, PayerLookupPayload, PayerResult } from './payer-adapter';

@Injectable()
export class EdchPayerAdapter implements PayerAdapter {
  async lookup(_payload: PayerLookupPayload, requestId: string): Promise<PayerResult> {
    return {
      records: [], status: 'PENDING', referenceId: `EDCH-${requestId}`,
      errorCode: 'EDCH_PENDING', errorMessage: 'EDCH/DHPO eligibility verification is pending.',
    };
  }
}
