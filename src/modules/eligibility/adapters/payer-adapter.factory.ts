import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EdchPayerAdapter } from './edch-payer.adapter';
import { MockPayerAdapter } from './mock-payer.adapter';
import { PayerAdapter } from './payer-adapter';

@Injectable()
export class PayerAdapterFactory {
  constructor(
    private readonly config: ConfigService,
    private readonly mock: MockPayerAdapter,
    private readonly edch: EdchPayerAdapter,
  ) {}

  get provider(): string {
    return (this.config.get<string>('PAYER_PROVIDER') ?? process.env.PAYER_PROVIDER ?? 'mock').trim().toLowerCase();
  }

  get(): PayerAdapter {
    if (this.provider === 'mock') return this.mock;
    if (this.provider === 'edch') return this.edch;
    throw new Error(`Unsupported payer provider: ${this.provider}`);
  }
}
