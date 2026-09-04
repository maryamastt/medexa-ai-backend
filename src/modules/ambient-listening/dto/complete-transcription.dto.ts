import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { ScribeLocale } from '../ambient-listening.enums';

/** Optional body when finalizing WP-28 transcription. */
export class CompleteTranscriptionDto {
  @ApiPropertyOptional({ description: 'Override transcript when STT is unavailable' })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  transcriptOverride?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  durationSeconds?: number;

  @ApiPropertyOptional({
    description: 'Base64-encoded final audio when chunks were not streamed',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50_000_000)
  audioContentBase64?: string;

  @ApiPropertyOptional({ example: 'audio/webm' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  audioContentType?: string;

  @ApiPropertyOptional({ enum: ScribeLocale })
  @IsOptional()
  @IsIn(Object.values(ScribeLocale))
  locale?: ScribeLocale;
}
