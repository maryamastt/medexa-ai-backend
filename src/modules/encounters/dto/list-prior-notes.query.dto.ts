import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

function parseBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
}

/** Query params for WP-176 GET /patients/{patientId}/notes */
export class ListPriorNotesQueryDto {
  @ApiPropertyOptional({ description: 'Filter by visit department' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  department?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  before?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  after?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Exclude notes from this visit' })
  @IsOptional()
  @IsUUID()
  excludeVisitId?: string;

  @ApiPropertyOptional({ default: true, description: 'Return SOW summary fields only' })
  @IsOptional()
  @Transform(({ value }) => parseBoolean(value))
  @IsBoolean()
  summary?: boolean = true;
}
