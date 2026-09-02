import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

/**
 * Deliberately empty — finding C4.
 *
 * This class used to carry `hitlConfirmed: boolean`, which let the caller assert
 * its own human approval. Approval is now a separate transition
 * (`POST /orders/:serviceOrderId/review`, scope `preauth:approve`) that writes a
 * durable `preauth_review` row, and `SubmissionService` reads that row. There is
 * nothing left for a submit body to say: every input to the decision is already
 * persisted server-side, which is also what makes the decision reproducible
 * after the fact (HLD §7).
 *
 * Optional fields below are accepted for FE compat and ignored server-side.
 */
export class SubmitPreauthDto {
  @ApiPropertyOptional({ description: 'Ignored — retained for client compat' })
  @IsOptional()
  @IsString()
  disposition?: string;

  @ApiPropertyOptional({ description: 'Ignored when Idempotency-Key header is set' })
  @IsOptional()
  @IsString()
  idempotencyKey?: string;

  @ApiPropertyOptional({ description: 'Ignored — tenant comes from verified principal' })
  @IsOptional()
  @IsString()
  tenantId?: string;
}

export class IngestDecisionXmlDto {
  @ApiProperty({ description: 'Official PriorAuthorization XML from payer/TPA' })
  @IsString()
  xml!: string;
}

export class IngestDecisionDto {
  @ApiProperty({
    enum: ['Approved', 'Partial', 'Denied', 'MoreInfo', 'Pending'],
  })
  @IsString()
  payerDecision!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  authorizationNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  fhirClaimresponseId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  expiresAt?: string;
}
