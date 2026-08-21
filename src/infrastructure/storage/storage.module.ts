import { Module } from '@nestjs/common';
import { S3ClientService } from './s3.client';

@Module({
  providers: [S3ClientService],
  exports: [S3ClientService],
})
export class StorageModule {}
