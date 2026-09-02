import { Module } from '@nestjs/common';
import { KmsVaultService } from './kms-vault.service';
import { TokenizationService } from './tokenization.service';

@Module({
  providers: [TokenizationService, KmsVaultService],
  exports: [TokenizationService, KmsVaultService],
})
export class DeidentificationModule {}
