import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class RemitLineIngestDto {
  @ApiPropertyOptional({ description: 'eClaim Activity.ID matching submitted claim', example: '77112' })
  @IsString()
  @IsOptional()
  activityId?: string;

  @IsString()
  @IsOptional()
  activity_id?: string;

  @ApiPropertyOptional({ description: 'CPT / DHA procedure code', example: '99213' })
  @IsString()
  @IsOptional()
  code?: string;

  @IsString()
  @IsOptional()
  cpt_code?: string;

  @ApiPropertyOptional({ description: 'Billed amount in AED', example: 350.0 })
  @IsOptional()
  netAed?: number;

  @IsOptional()
  net_aed?: number;

  @IsOptional()
  billed_amount?: number;

  @ApiPropertyOptional({ description: 'Payment amount in AED settled by payer', example: 300.0 })
  @IsOptional()
  paymentAmountAed?: number;

  @IsOptional()
  payment_amount_aed?: number;

  @IsOptional()
  paid_amount?: number;

  @ApiPropertyOptional({ description: 'DHA Denial reason code (e.g. PRCE-002, AUTH-001)', example: 'PRCE-002' })
  @IsString()
  @IsOptional()
  denialCode?: string;

  @IsString()
  @IsOptional()
  denial_code?: string;

  @ApiPropertyOptional({ description: 'Payer adjustment CARC/RARC reason text', example: 'Contractual discount' })
  @IsString()
  @IsOptional()
  adjustmentReason?: string;

  @IsString()
  @IsOptional()
  adjustment_reason?: string;
}

export class PlbAdjustmentIngestDto {
  @ApiProperty({ description: 'PLB reason code or text', example: 'WO' })
  @IsString()
  reason!: string;

  @ApiPropertyOptional({ description: 'PLB reference', example: 'PLB-001' })
  @IsString()
  @IsOptional()
  reference?: string;

  @ApiProperty({ description: 'Credit amount in AED (positive = payer credit)', example: 50 })
  @IsNumber()
  amountAed!: number;

  @IsOptional()
  amount_aed?: number;

  @ApiPropertyOptional({ description: 'Claim reference when PLB is claim-specific' })
  @IsString()
  @IsOptional()
  claimRef?: string;

  @IsString()
  @IsOptional()
  claim_ref?: string;
}

export class RemittanceIngestDto {
  @ApiPropertyOptional({ description: "Payer's settlement batch / check reference", example: 'BT2600222032' })
  @IsString()
  @IsOptional()
  paymentReference?: string;

  @IsString()
  @IsOptional()
  payment_reference?: string;

  @IsString()
  @IsOptional()
  remittance_number?: string;

  @ApiPropertyOptional({ description: 'Unique clearinghouse transmission ID for replay rejection', example: 'DHPO-TX-998811' })
  @IsString()
  @IsOptional()
  transactionReference?: string;

  @IsString()
  @IsOptional()
  transaction_reference?: string;

  @ApiPropertyOptional({ description: 'Claim reference or case identifier', example: 'CLM-1002' })
  @IsString()
  @IsOptional()
  claimRef?: string;

  @IsString()
  @IsOptional()
  claim_ref?: string;

  @IsString()
  @IsOptional()
  claim_id?: string;

  @ApiPropertyOptional({ description: 'Date of settlement (YYYY-MM-DD)', example: '2026-08-21' })
  @IsOptional()
  dateSettlement?: string;

  @IsOptional()
  date_settlement?: string;

  @IsOptional()
  paid_at?: string;

  @ApiPropertyOptional({ description: 'Payer identifier / code', example: 'INS026' })
  @IsString()
  @IsOptional()
  idPayer?: string;

  @IsString()
  @IsOptional()
  id_payer?: string;

  @ApiPropertyOptional({ description: 'Encrypted ERA XML S3 storage key', example: 'era/BT2600222032.xml' })
  @IsString()
  @IsOptional()
  xmlS3Key?: string;

  @IsString()
  @IsOptional()
  xml_s3_key?: string;

  @ApiPropertyOptional({ description: 'Allow replay of transaction reference for testing', example: false })
  @IsBoolean()
  @IsOptional()
  allowReplay?: boolean;

  @IsBoolean()
  @IsOptional()
  allow_replay?: boolean;

  @ApiPropertyOptional({
    description:
      'Ops smoke only (AWS setup § synthetic ACK + mock ERA). When true (or RECON_ALLOW_SYNTHETIC_SPINE=true), invent/ensure ACK spine if no Claim Submission exists. Default false — require real ACKNOWLEDGED claim.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  allowSyntheticClaim?: boolean;

  @IsBoolean()
  @IsOptional()
  allow_synthetic_claim?: boolean;

  @ApiPropertyOptional({
    description:
      'Live pipeline lab: persist variance/denial side effects even when recon agent mode is SHADOW/ASSIST.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  forceApplySideEffects?: boolean;

  @IsBoolean()
  @IsOptional()
  force_apply_side_effects?: boolean;

  @ApiPropertyOptional({
    description: 'Submitted claim activities (WP-71) to correlate against. If omitted, ERA lines are used as the billed set.',
  })
  @IsOptional()
  @IsArray()
  submittedActivities?: Array<{
    activityId?: string;
    activity_id?: string;
    code?: string;
    netAed?: number;
    net_aed?: number;
  }>;

  @IsOptional()
  @IsArray()
  submitted_activities?: Array<{
    activityId?: string;
    activity_id?: string;
    code?: string;
    netAed?: number;
    net_aed?: number;
  }>;

  @ApiProperty({ description: 'List of remittance line items', type: [RemitLineIngestDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RemitLineIngestDto)
  lines!: RemitLineIngestDto[];

  @ApiPropertyOptional({
    description: 'Provider-level adjustments (PLB) on remittance envelope',
    type: [PlbAdjustmentIngestDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlbAdjustmentIngestDto)
  plbAdjustments?: PlbAdjustmentIngestDto[];

  @IsOptional()
  @IsArray()
  plb_adjustments?: PlbAdjustmentIngestDto[];
}

export class RemittanceIngestResponseDto {
  @ApiProperty({ example: 'Ingested' })
  status!: string;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  remittanceId!: string;

  @ApiProperty({ example: 'CLM-1002' })
  claimId!: string;

  @ApiProperty({ example: 2 })
  lineCount!: number;

  @ApiPropertyOptional({ example: ['Line 3: Invalid numeric value for payment_amount'] })
  parseErrors?: string[];

  @ApiPropertyOptional({ example: 'OPEN_VARIANCE' })
  decision?: string;

  @ApiPropertyOptional({ example: 'Open variance and route to Denial Appeal' })
  recommendedAction?: string;

  @ApiPropertyOptional({ example: true })
  denialRouted?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  denialCaseId?: string;

  @ApiPropertyOptional()
  denialRecord?: Record<string, unknown>;
  @ApiPropertyOptional()
  confidence?: number;

  @ApiPropertyOptional()
  explanation?: string;

  @ApiPropertyOptional({ type: [String] })
  citedRuleIds?: string[];

  @ApiPropertyOptional()
  agentKey?: string;
}
