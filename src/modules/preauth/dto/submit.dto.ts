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
 * Kept as a class rather than deleted so the route's Swagger contract stays
 * explicit about accepting no parameters.
 */
export class SubmitPreauthDto {}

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
