import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

export class CreateConsultationNoteDto {
  @ApiPropertyOptional({ description: 'Visit id — must match the encounter visit when supplied.' })
  @IsOptional()
  @IsUUID()
  visitId?: string;

  @ApiPropertyOptional({
    description: 'When true, seed supported sections from the reviewed SOAP note (never MDM).',
  })
  @IsOptional()
  @IsBoolean()
  initializeFromReviewedSoap?: boolean;

  @ApiPropertyOptional({ description: 'AppUser uuid for authoredBy when dev soft-account is in use.' })
  @IsOptional()
  @IsUUID()
  clinicianId?: string;
}
