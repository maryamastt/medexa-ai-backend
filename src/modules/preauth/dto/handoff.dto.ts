import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type { AgentRecommendation, RuleCitation } from '../../../common/contracts/api-objects';

class HandoffCitationDto {
  @ApiProperty()
  @IsString()
  ruleId!: string;

  @ApiProperty()
  @IsString()
  source!: string;

  @ApiProperty()
  @IsString()
  code!: string;

  @ApiProperty()
  @IsString()
  outcome!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  text?: string;
}

/**
 * Typed Eligibility → Pre-Auth handoff (SOW / HLD / API §5.6).
 */
export class EligibilityPreauthHandoffDto {
  @ApiProperty()
  @IsUUID()
  tenantId!: string;

  @ApiProperty()
  @IsUUID()
  visitId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  caseId?: string | null;

  @ApiProperty()
  @IsUUID()
  eligibilityCheckId!: string;

  @ApiProperty()
  @IsString()
  serviceCode!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  serviceOrderId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  authRequired!: boolean | null;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  @Max(100)
  readinessScore!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  networkStatus?: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  missingInformation!: string[];

  @ApiProperty({ type: [HandoffCitationDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HandoffCitationDto)
  citations!: RuleCitation[];

  @ApiPropertyOptional()
  @IsOptional()
  recommendation?: AgentRecommendation;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  handedOffAt?: string;
}
