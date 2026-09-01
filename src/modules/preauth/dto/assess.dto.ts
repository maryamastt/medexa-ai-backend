import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString } from 'class-validator';

export class AssessPreauthDto {
  @ApiPropertyOptional({
    description: 'Optional clinical facts override for dry-run / tests',
  })
  @IsOptional()
  @IsObject()
  factsOverride?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}
