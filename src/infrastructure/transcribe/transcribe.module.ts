import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { TranscribeService } from './transcribe.service';

@Module({
  imports: [StorageModule],
  providers: [TranscribeService],
  exports: [TranscribeService],
})
export class TranscribeModule {}
