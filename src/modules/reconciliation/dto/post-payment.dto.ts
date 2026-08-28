import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class PostPaymentDto {
  @ApiPropertyOptional({ description: 'Optional specific remittance ID to post', example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  @IsString()
  @IsOptional()
  remittanceId?: string;

  /** FE snake_case alias for remittanceId (optional — case spine resolves remittance). */
  @IsString()
  @IsOptional()
  remittance_id?: string;

  @ApiPropertyOptional({ description: 'Biller or supervisor sign-off notes', example: 'Verified EOB batch settlement' })
  @IsString()
  @IsOptional()
  note?: string;
}

export class PostPaymentResponseDto {
  @ApiProperty({ example: 'PAID' })
  paymentStatus!: string;

  @ApiProperty({ example: '2026-08-21T12:00:00.000Z' })
  postedAt!: string;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  reconciliationId!: string;

  @ApiProperty({ example: 'CLM-1001' })
  claimId!: string;

  @ApiPropertyOptional({ example: 'Paid' })
  claim_status?: string;

  @ApiPropertyOptional({ example: 'Paid' })
  payment_status?: string;

  @ApiPropertyOptional({ example: '2026-08-21T12:00:00.000Z' })
  posted_at?: string;

  @ApiPropertyOptional({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  reconciliation_id?: string;

  /** Minimal FHIR PaymentReconciliation artifact (P4 stub). */
  @ApiPropertyOptional()
  fhirPaymentReconciliation?: Record<string, unknown>;
}
