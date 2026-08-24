import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { TransformResolutionKind } from '../compat';
import { ReconExceptionResolutionKind } from '../enums';

export class ResolveExceptionDto {
  @ApiPropertyOptional({
    description: 'Exception resolution categorization',
    example: 'CORRELATED',
  })
  @IsOptional()
  resolutionKind?: ReconExceptionResolutionKind;

  @ApiPropertyOptional({ description: 'Alias for resolutionKind', example: 'Correlated' })
  @IsOptional()
  resolution_kind?: string;

  @ApiPropertyOptional({ description: 'Audit notes describing how the exception was cleared', example: 'Matched Activity 99999 to submitted ServiceLine manually' })
  @IsString()
  @IsOptional()
  notes?: string;
}

export class ResolveExceptionResponseDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  exceptionId!: string;

  @ApiProperty({ example: 'RESOLVED' })
  status!: string;

  @ApiProperty({ example: 'CORRELATED' })
  resolutionKind!: string;

  @ApiProperty({ example: '2026-08-21T12:00:00.000Z' })
  resolvedAt!: string;

  @ApiProperty({ example: 'RESOLVED', description: 'Updated reconciliation investigation gate status' })
  reconciliationInvestigationStatus!: string;
}
