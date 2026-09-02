import { IsIn, IsOptional } from 'class-validator';

export type NoteExportFormat = 'json' | 'fhir';

export class ExportNoteQueryDto {
  @IsOptional()
  @IsIn(['json', 'fhir'])
  format: NoteExportFormat = 'json';
}
