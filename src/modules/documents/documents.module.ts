import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import {
  DocumentScanner,
  MockDocumentScanner,
} from './ports/document-scanner';

@Module({
  imports: [CommonModule, StorageModule],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    MockDocumentScanner,
    { provide: DocumentScanner, useExisting: MockDocumentScanner },
  ],
  exports: [DocumentsService, DocumentScanner, MockDocumentScanner],
})
export class DocumentsModule {}
