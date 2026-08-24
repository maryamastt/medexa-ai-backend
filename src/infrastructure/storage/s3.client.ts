import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** S3 documents stub — clinical docs / attachments (encrypted at rest via KMS). */
@Injectable()
export class S3ClientService {
  private readonly logger = new Logger(S3ClientService.name);

  constructor(private readonly config: ConfigService) {}

  async getObjectKeyHint(documentId: string): Promise<string> {
    const bucket = this.config.get<string>('s3.documentsBucket') ?? 'medexa-documents';
    this.logger.debug(`S3 stub document=${documentId} bucket=${bucket}`);
    return `s3://${bucket}/documents/${documentId}`;
  }
}
