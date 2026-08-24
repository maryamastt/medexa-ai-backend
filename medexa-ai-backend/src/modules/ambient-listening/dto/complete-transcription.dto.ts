import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Min } from 'class-validator';

/** Optional body when finalizing WP-28 transcription (stub STT may ignore). */
export class CompleteTranscriptionDto {
  @ApiPropertyOptional({ description: 'Override transcript if STT stub' })
  @IsOptional()
  @IsString()
  transcriptOverride?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  durationSeconds?: number;
}
