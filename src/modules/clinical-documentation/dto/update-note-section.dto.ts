import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateNoteSectionDto {
  @ApiProperty({ description: 'Section narrative (PHI — encrypted at rest).' })
  @IsString()
  @MaxLength(20000)
  narrative!: string;

  @ApiProperty({
    required: false,
    description: 'True only when content remains AI/SOAP assisted. Clinician edits default to false.',
  })
  @IsOptional()
  @IsBoolean()
  aiAssisted?: boolean;
}
