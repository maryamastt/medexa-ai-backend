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

const pick = (...vals: unknown[]) => vals.find((v) => v !== undefined && v !== null);

export class RemitLineIngestDto {
  @ApiProperty({ description: 'eClaim Activity.ID matching submitted claim', example: '77112' })
  @Transform(({ obj, value }) => String(pick(value, obj.activityId, obj.activity_id, obj.line_number) ?? ''))
  @IsString()
  @IsOptional()
  activityId!: string;

  @ApiProperty({ description: 'CPT / DHA procedure code', example: '99213' })
  @Transform(({ obj, value }) => String(pick(value, obj.code, obj.cpt_code) ?? ''))
  @IsString()
  @IsOptional()
  code!: string;

  @ApiProperty({ description: 'Billed amount in AED', example: 350.0 })
  @Transform(({ obj, value }) => Number(pick(value, obj.netAed, obj.net_aed, obj.billed_amount)))
  @IsNumber()
  netAed!: number;

  @ApiProperty({ description: 'Payment amount in AED settled by payer', example: 300.0 })
  @Transform(({ obj, value }) => Number(pick(value, obj.paymentAmountAed, obj.payment_amount_aed, obj.paid_amount)))
  @IsNumber()
  paymentAmountAed!: number;

  @ApiPropertyOptional({ description: 'DHA Denial reason code (e.g. PRCE-002, AUTH-001)', example: 'PRCE-002' })
  @Transform(({ obj, value }) => pick(value, obj.denialCode, obj.denial_code) as string | undefined)
  @IsString()
  @IsOptional()
  denialCode?: string;

  @ApiPropertyOptional({ description: 'Payer adjustment CARC/RARC reason text', example: 'Contractual discount' })
  @Transform(({ obj, value }) => pick(value, obj.adjustmentReason, obj.adjustment_reason) as string | undefined)
  @IsString()
  @IsOptional()
  adjustmentReason?: string;
}

export class RemittanceIngestDto {
  @ApiProperty({ description: "Payer's settlement batch / check reference", example: 'BT2600222032' })
  @Transform(({ obj, value }) =>
    String(pick(value, obj.paymentReference, obj.payment_reference, obj.remittance_number) ?? ''),
  )
  @IsString()
  @IsNotEmpty()
  paymentReference!: string;

  @ApiPropertyOptional({ description: 'Unique clearinghouse transmission ID for replay rejection', example: 'DHPO-TX-998811' })
  @Transform(({ obj, value }) =>
    (pick(value, obj.transactionReference, obj.transaction_reference) as string | undefined) ?? undefined,
  )
  @IsString()
  @IsOptional()
  transactionReference?: string;

  @ApiProperty({ description: 'Claim reference or case identifier', example: 'CLM-1002' })
  @Transform(({ obj, value }) => String(pick(value, obj.claimRef, obj.claim_ref, obj.claim_id) ?? ''))
  @IsString()
  @IsNotEmpty()
  claimRef!: string;

  @ApiPropertyOptional({ description: 'Date of settlement (YYYY-MM-DD)', example: '2026-08-21' })
  @Transform(({ obj, value }) => pick(value, obj.dateSettlement, obj.date_settlement, obj.paid_at) as string | undefined)
  @IsDateString()
  @IsOptional()
  dateSettlement?: string;

  @ApiPropertyOptional({ description: 'Payer identifier / code', example: 'INS026' })
  @Transform(({ obj, value }) => pick(value, obj.idPayer, obj.id_payer) as string | undefined)
  @IsString()
  @IsOptional()
  idPayer?: string;

  @ApiPropertyOptional({ description: 'Encrypted ERA XML S3 storage key', example: 'era/BT2600222032.xml' })
  @Transform(({ obj, value }) => pick(value, obj.xmlS3Key, obj.xml_s3_key) as string | undefined)
  @IsString()
  @IsOptional()
  xmlS3Key?: string;

  @ApiPropertyOptional({ description: 'Allow replay of transaction reference for testing', example: false })
  @Transform(({ obj, value }) => pick(value, obj.allowReplay, obj.allow_replay) as boolean | undefined)
  @IsBoolean()
  @IsOptional()
  allowReplay?: boolean;

  @ApiProperty({ description: 'List of remittance line items', type: [RemitLineIngestDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RemitLineIngestDto)
  lines!: RemitLineIngestDto[];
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
}
