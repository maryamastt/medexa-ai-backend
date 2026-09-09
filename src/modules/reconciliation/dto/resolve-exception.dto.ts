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
  @TransformResolutionKind()
  resolutionKind?: ReconExceptionResolutionKind;

  @ApiPropertyOptional({ description: 'Alias for resolutionKind', example: 'Correlated' })
  @IsOptional()
  @TransformResolutionKind()
  resolution_kind?: string;

  @ApiPropertyOptional({ description: 'Audit notes describing how the exception was cleared', example: 'Matched Activity 99999 to submitted ServiceLine manually' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiPropertyOptional({
    description: 'ERA activity ID to link when resolving MissingRemitLine as Correlated',
    example: 'ERA-ACT-99213',
  })
  @IsString()
  @IsOptional()
  correlatedActivityId?: string;

  @ApiPropertyOptional({ description: 'Alias for correlatedActivityId', example: 'ERA-ACT-99213' })
  @IsString()
  @IsOptional()
  correlated_activity_id?: string;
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

  @ApiPropertyOptional({ description: 'True when UnpaidActivity resolution routed a variance to Denials' })
  denial_routed?: boolean;

  @ApiPropertyOptional({ description: 'Variance created after UnpaidActivity gate clear' })
  variance?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Denial case handoff when routed to appeal' })
  denial?: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: 'True when DataDiscrepancy resolution set an ERA/remittance hold' })
  data_issue_flag?: boolean;
}
