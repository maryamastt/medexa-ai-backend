import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { InvestigationStatus, ReconStatus } from '../enums';

export class RemittanceWorklistQueryDto {
  @ApiPropertyOptional({ enum: ReconStatus, description: 'Filter by claim reconciliation status' })
  @IsEnum(ReconStatus)
  @IsOptional()
  status?: ReconStatus;

  @ApiPropertyOptional({ description: 'Filter by payer code / ID', example: 'INS026' })
  @IsString()
  @IsOptional()
  payer?: string;

  @ApiPropertyOptional({ enum: InvestigationStatus, description: 'Filter by investigation gate status' })
  @IsEnum(InvestigationStatus)
  @IsOptional()
  investigationStatus?: InvestigationStatus;

  @ApiPropertyOptional({ description: 'Max records to return', example: 200 })
  @IsOptional()
  limit?: number;

  @ApiPropertyOptional({ description: 'Record offset for pagination', example: 0 })
  @IsOptional()
  offset?: number;

  @ApiPropertyOptional({ description: 'Search term', example: 'Sara' })
  @IsString()
  @IsOptional()
  q?: string;

  @ApiPropertyOptional({ description: 'Page index' })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ description: 'Page size' })
  @IsOptional()
  page_size?: number;
}

export class RemittanceWorklistSummaryDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({ example: 'BT2600222032' })
  paymentReference!: string;

  @ApiProperty({ example: 'CLM-1002' })
  claimId!: string;

  @ApiProperty({ example: 'INS026' })
  payerCode!: string;

  @ApiProperty({ example: 350.0 })
  billedAed!: number;

  @ApiProperty({ example: 140.0 })
  paidAed!: number;

  @ApiProperty({ example: 210.0 })
  varianceAed!: number;

  @ApiProperty({ enum: ReconStatus, example: ReconStatus.UNDERPAID })
  status!: ReconStatus;

  @ApiProperty({ enum: InvestigationStatus, example: InvestigationStatus.NONE })
  investigationStatus!: InvestigationStatus;

  @ApiProperty({ example: 2 })
  lineCount!: number;

  @ApiProperty({ example: '2026-08-21T12:00:00.000Z' })
  receivedAt!: string;
}
