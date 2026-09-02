import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsString } from 'class-validator';
import { TransformReasonCode } from '../compat';
import { VarianceReasonCode } from '../enums';

export class FlagVarianceDto {
  @ApiPropertyOptional({ description: 'Optional specific remittance ID' })
  @IsString()
  @IsOptional()
  remittanceId?: string;

  @ApiPropertyOptional({
    description: 'Variance reason code (Nest enum or legacy ContractualWriteOff / GenuineUnderpayment / PayerError)',
    example: 'GENUINE_UNDERPAYMENT',
  })
  @TransformReasonCode()
  @IsOptional()
  @IsEnum(VarianceReasonCode)
  reasonCode?: VarianceReasonCode;

  @IsOptional()
  reason_code?: string;

  @IsOptional()
  variance_reason?: string;

  @IsOptional()
  varianceReason?: string;

  @ApiPropertyOptional({ description: 'Clinical or billing reasoning description', example: 'Underpaid by 210 AED due to fee schedule discrepancy' })
  @IsString()
  @IsOptional()
  reasoning?: string;

  @ApiPropertyOptional({ description: 'Assigned dispute owner ID (AppUser UUID)', example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  @IsString()
  @IsOptional()
  ownerId?: string;

  @ApiPropertyOptional({ description: 'Assigned dispute owner display name', example: 'Sarah Johnson' })
  @IsString()
  @IsOptional()
  ownerName?: string;

  /** FE snake_case alias for ownerName */
  @IsString()
  @IsOptional()
  owner_name?: string;

  @ApiPropertyOptional({ description: 'Regulatory appeal resolution due date', example: '2026-09-04' })
  @IsDateString()
  @IsOptional()
  dueDate?: string;

  /** FE snake_case alias for dueDate */
  @IsDateString()
  @IsOptional()
  due_date?: string;

  @IsOptional()
  remittance_id?: string;
}

export class FlagVarianceResponseDto {
  @ApiProperty({ example: 'PARTIALLY_PAID' })
  paymentStatus!: string;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  varianceId!: string;

  @ApiProperty({ example: 210.0 })
  amountAed!: number;

  @ApiProperty({ example: true })
  denialRouted!: boolean;

  @ApiPropertyOptional({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  appealId?: string | null;
}
