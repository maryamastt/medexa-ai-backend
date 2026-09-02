import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { NotesController } from './notes.controller';
import { NotesExportService } from './notes-export.service';

/** WP-177 — signed consultation note presentation / export. */
@Module({
  imports: [CommonModule, PrismaModule],
  controllers: [NotesController],
  providers: [NotesExportService],
  exports: [NotesExportService],
})
export class ConsultationNotesModule {}
