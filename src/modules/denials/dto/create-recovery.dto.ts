import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export enum RecoveryReason {
  ON_SITE_AUDIT = 'On-site audit',
  FRAUD = 'Fraud',
  WASTE = 'Waste',
  ABUSE = 'Abuse',
  VOLUNTARY_SELF_REPORT = 'Voluntary self-report',
  CODING_ERROR = 'Coding error',
  COURT_RULING = 'Court ruling',
  DUPLICATE_BILLING = 'Duplicate billing',
  OVERBILLING = 'Overbilling',
  SUBROGATION = 'Subrogation',
}

export enum SubrogationTarget {
  MOTOR_POLICY = "Motor policy",
  WORKMENS_COMPENSATION = "Workmen's compensation",
  THIRD_PARTY_LIABILITY = "Third-party liability",
}

export class CreateRecoveryDto {
  @ApiPropertyOptional({ description: 'Originating case ID', example: 'd3b07384-d113-4603-9c0e-69d663e636b0' })
  @IsOptional()
  @IsUUID()
  caseId?: string;

  @ApiProperty({ description: 'Reason for recovery case', enum: RecoveryReason, example: 'On-site audit' })
  @IsNotEmpty()
  @IsString()
  reason!: string;

  @ApiPropertyOptional({ description: 'Subrogation target (if subrogation)', enum: SubrogationTarget })
  @IsOptional()
  @IsString()
  subrogationTarget?: string;

  @ApiProperty({ description: 'Amount AED demanded or at stake', example: 12500.50 })
  @IsNotEmpty()
  @IsNumber()
  @Min(0)
  amountAed!: number;

  @ApiPropertyOptional({ description: 'Fraud, Waste, or Abuse flag', default: false })
  @IsOptional()
  @IsBoolean()
  fwaFlag?: boolean;

  @ApiPropertyOptional({ description: 'Whether HICAL report to DHIC is mandated', default: false })
  @IsOptional()
  @IsBoolean()
  hicalRequired?: boolean;
}
