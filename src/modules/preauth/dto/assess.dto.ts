import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsObject, IsOptional, IsString } from 'class-validator';

export class AssessPreauthDto {
  @ApiPropertyOptional({
    description: 'Optional clinical facts override for dry-run / tests',
  })
  @IsOptional()
  @IsObject()
  factsOverride?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Run assessment without persisting (policy preview + layers only)',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  idempotencyKey?: string;

  /** Accepted for FE compat — ignored; narrative is a separate endpoint unless agent/run. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  nearSlaBreach?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  includeNarrative?: boolean;
}
