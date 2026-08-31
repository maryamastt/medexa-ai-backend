import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class RuleSelectorDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  payerId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  procedureCodes?: string[];

  @ApiProperty({ example: 'Pre-Authorization' })
  @IsString()
  workflowStep!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  encounterClass?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  facilityId?: string;
}

export class CreateRuleDto {
  @ApiProperty({ example: 'PA-133' })
  @IsString()
  @MaxLength(64)
  code!: string;

  @ApiPropertyOptional({ enum: ['Medexa', 'Learned'], default: 'Medexa' })
  @IsOptional()
  @IsString()
  source?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scope?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  condition?: string;

  @ApiProperty({ example: 'Require imaging report' })
  @IsString()
  handling!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  provenance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @ApiPropertyOptional({ enum: ['Pass', 'Fail', 'Warning'], default: 'Fail' })
  @IsOptional()
  @IsString()
  outcome?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reasonCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  text?: string;

  @ApiProperty({ type: RuleSelectorDto })
  @ValidateNested()
  @Type(() => RuleSelectorDto)
  selector!: RuleSelectorDto;
}

export class PublishVersionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  condition?: string;

  @ApiProperty({ enum: ['Pass', 'Fail', 'Warning'] })
  @IsString()
  outcome!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reasonCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  text?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  handling?: string;

  @ApiProperty()
  @IsDateString()
  effectiveFrom!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rulesetVersion?: string;
}

export class RetireRuleDto {
  @ApiProperty()
  @IsDateString()
  effectiveTo!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}

export class EvaluateRulesDto {
  @ApiProperty({ example: 'Pre-Authorization' })
  @IsString()
  workflowStep!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  payer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  procedureCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  encounterClass?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  facilityId?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  facts?: Record<string, unknown>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  asOfDate?: string;
}

export class PromoteLearnedRuleDto {
  @ApiProperty()
  @IsUUID()
  divergenceResolutionId!: string;

  @ApiProperty({ type: CreateRuleDto })
  @ValidateNested()
  @Type(() => CreateRuleDto)
  draft!: CreateRuleDto;
}
