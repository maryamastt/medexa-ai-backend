import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class UploadAudioChunkDto {
  @ApiProperty({ minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  chunkSequence!: number;

  @ApiProperty({ description: 'Base64-encoded audio chunk' })
  @IsString()
  @MaxLength(10_000_000)
  audioContentBase64!: string;

  @ApiPropertyOptional({ example: 'audio/webm' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  audioContentType?: string;
}
