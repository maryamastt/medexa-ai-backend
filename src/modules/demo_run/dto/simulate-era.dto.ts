import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';

export class SimulateEraDto {
  @ApiPropertyOptional({ example: 0.85, description: 'Fraction of billed amount paid (0–1)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  payRatio?: number;

  @ApiPropertyOptional({ example: 'PRCE-002' })
  @IsOptional()
  @IsString()
  denialCode?: string;

  @ApiPropertyOptional({ example: 'Contractual adjustment' })
  @IsOptional()
  @IsString()
  adjustmentReason?: string;

  @ApiPropertyOptional({ description: 'Advance to next profile remittance knob set after ingest' })
  @IsOptional()
  @IsBoolean()
  advanceIteration?: boolean;
}
