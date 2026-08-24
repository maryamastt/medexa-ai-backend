import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class PublishRuleDto {
  @IsString()
  code!: string;

  @IsString()
  workflowStep!: string;

  @IsString()
  handling!: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  condition?: string;

  @IsOptional()
  @IsString()
  payer?: string;

  @IsOptional()
  @IsString()
  provenance?: string;

  @IsOptional()
  @IsString()
  effectiveFrom?: string;

  @IsOptional()
  @IsString()
  effectiveTo?: string;

  @IsOptional()
  @IsIn(['Pass', 'Fail', 'Warning'])
  outcome?: 'Pass' | 'Fail' | 'Warning';

  @IsOptional()
  @IsString()
  reasonCode?: string;

  @IsOptional()
  @IsString()
  source?: string;
}

export class EvaluateRulesDto {
  @IsOptional()
  @IsString()
  workflowStep?: string;

  @IsOptional()
  @IsString()
  ruleSetKey?: string;

  @IsOptional()
  @IsString()
  payer?: string;

  @IsOptional()
  @IsString()
  asOf?: string;

  @IsOptional()
  @IsBoolean()
  includeAdmission?: boolean;

  @IsOptional()
  @IsObject()
  facts?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  caseId?: string;
}

export class LearnedDraftDto {
  @IsString()
  code!: string;

  @IsString()
  workflowStep!: string;

  @IsString()
  handling!: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  condition?: string;

  @IsOptional()
  @IsString()
  payer?: string;

  @IsOptional()
  @IsString()
  effectiveFrom?: string;
}

export class PromoteLearnedDto {
  @IsString()
  resolutionId!: string;

  @ValidateNested()
  @Type(() => LearnedDraftDto)
  draft!: LearnedDraftDto;
}

export class ImportBrvrEntryDto {
  @IsString()
  eclVrId!: string;

  @IsString()
  object!: string;

  @IsString()
  element!: string;

  @IsString()
  rule!: string;

  @IsArray()
  @IsString({ each: true })
  transactions!: string[];

  @IsOptional()
  @IsBoolean()
  local?: boolean;
}

export class ImportBrvrDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportBrvrEntryDto)
  entries!: ImportBrvrEntryDto[];
}

export class ResolveDivergenceDto {
  @IsString()
  tenantId!: string;

  @IsString()
  agent!: string;

  @IsString()
  payer!: string;

  @IsString()
  categoryKey!: string;

  @IsOptional()
  @IsString()
  caseId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
