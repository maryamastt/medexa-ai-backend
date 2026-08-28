import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { DIVERGENCE_CATEGORIES } from '../divergence-categories';

export class ReviewAgentDecisionDto {
  @ApiProperty({
    description: 'accept | reject | override | escalate',
    example: 'accept',
  })
  @IsString()
  @IsNotEmpty()
  decision!: string;

  @ApiPropertyOptional({
    description: `Required for reject/override — one of: ${DIVERGENCE_CATEGORIES.join(', ')}`,
    example: 'human-reviewer-correction',
  })
  @IsString()
  @IsOptional()
  reasonCategory?: string;

  @ApiPropertyOptional({
    description: 'Notes required with reject/override (free-text alone is not enough)',
    example: 'Payer CARC was applied in error by clearinghouse',
  })
  @IsString()
  @IsOptional()
  overrideReason?: string;

  /** FE snake_case aliases (ignored by handler; whitelisted for forbidNonWhitelisted). */
  @IsString()
  @IsOptional()
  remittanceId?: string;

  @IsString()
  @IsOptional()
  remittance_id?: string;

  @IsString()
  @IsOptional()
  owner_name?: string;

  @IsString()
  @IsOptional()
  due_date?: string;

  @IsString()
  @IsOptional()
  rejection_reason?: string;

  @IsString()
  @IsOptional()
  human_decision?: string;

  @IsString()
  @IsOptional()
  action?: string;

  @IsString()
  @IsOptional()
  reason_category?: string;
}
