import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class ReviewAgentDecisionDto {
  @ApiProperty({ description: 'Human reviewer decision (e.g. AGREE, OVERRIDE, REJECT)', example: 'OVERRIDE' })
  @IsString()
  @IsNotEmpty()
  decision!: string;

  @ApiPropertyOptional({ description: 'Reason for overriding or modifying the agent rollup', example: 'Payer CARC was applied in error by clearinghouse' })
  @IsString()
  @IsOptional()
  overrideReason?: string;
}
