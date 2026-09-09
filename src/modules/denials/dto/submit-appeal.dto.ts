import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ResubmissionType } from '@prisma/client';

export class SubmitAppealDto {
  @ApiPropertyOptional({
    description: 'Explicit eClaimLink Resubmission.Type override (Correction or InternalComplaint). If omitted, determined automatically from denial root cause.',
    enum: ResubmissionType,
  })
  @IsOptional()
  @IsEnum(ResubmissionType)
  resubmissionType?: ResubmissionType;

  @ApiPropertyOptional({
    description: 'Optional custom rebuttal or appeal comment to include in the eClaimLink Resubmission block.',
  })
  @IsOptional()
  @IsString()
  comment?: string;

  @ApiPropertyOptional({
    description: 'Optional supporting clinical/coverage document reference ID for eClaim attachment.',
  })
  @IsOptional()
  @IsString()
  attachmentDocumentId?: string;
}
