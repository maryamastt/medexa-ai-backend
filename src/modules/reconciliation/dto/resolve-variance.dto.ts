import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNumber, IsOptional, IsString } from 'class-validator';
import { TransformResolution } from '../compat';
import { VarianceStatus } from '../enums';

export class ResolveVarianceDto {
  @ApiProperty({
    description: 'Variance resolution outcome (RECOVERED / WRITTEN_OFF, or legacy recovered / written_off)',
    enum: [VarianceStatus.RECOVERED, VarianceStatus.WRITTEN_OFF],
    example: VarianceStatus.RECOVERED,
  })
  @TransformResolution()
  @IsEnum(VarianceStatus)
  @IsOptional()
  resolution?: VarianceStatus;

  @ApiPropertyOptional({
    description: 'Variance resolution action (ROUTE_TO_APPEAL | WRITE_OFF | OPEN_INVESTIGATION)',
    example: 'WRITE_OFF',
  })
  @IsString()
  @IsOptional()
  action?: string;

  @ApiPropertyOptional({ description: 'Mandatory on WRITE_OFF' })
  @IsString()
  @IsOptional()
  reason?: string;

  @ApiPropertyOptional({ description: 'Owner for an investigation' })
  @IsString()
  @IsOptional()
  assigneeId?: string;

  @ApiPropertyOptional({ description: 'Actual amount recovered in AED', example: 210.0 })
  @IsNumber()
  @IsOptional()
  resolvedAed?: number;

  /** FE snake_case alias for resolvedAed */
  @IsNumber()
  @IsOptional()
  resolved_amount?: number;

  /** FE alias — mapped via TransformResolution when resolution is unset */
  @IsString()
  @IsOptional()
  outcome?: string;

  @ApiPropertyOptional({ description: 'Resolution explanation / audit notes', example: 'Payer reprocessed and paid in full' })
  @IsString()
  @IsOptional()
  notes?: string;
}

export class ResolveVarianceResponseDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  varianceId!: string;

  @ApiProperty({ example: 'RECOVERED' })
  status!: string;

  @ApiPropertyOptional({ example: 210.0 })
  resolvedAed?: number | null;

  @ApiProperty({ example: '2026-08-21T12:00:00.000Z' })
  resolvedAt!: string;
}
