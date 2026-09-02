import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class PeriodDto {
  @IsDateString()
  start!: string;

  @IsOptional()
  @IsDateString()
  end?: string;
}

export class ObservationInputDto {
  @IsString()
  type!: string;

  @IsString()
  code!: string;

  @IsOptional()
  @IsString()
  value?: string;

  @IsOptional()
  @IsString()
  valueType?: string;
}

export class DiagnosisInputDto {
  @IsIn(['PRINCIPAL', 'SECONDARY', 'ADMITTING'])
  type!: string;

  @IsString()
  code!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  ordinal?: number;
}

export class ServiceLineInputDto {
  @IsString()
  code!: string;

  @IsOptional()
  @IsIn(['CPT', 'DHA-SERVICE', 'DHA', 'HCPCS', 'DDC'])
  codeSystem?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  quantity?: number;

  @IsNumber()
  @Min(0)
  net!: number;

  @IsString()
  clinicianLicenceId!: string;

  @IsOptional()
  @IsString()
  activityId?: string;

  @IsOptional()
  @IsString()
  priorAuthorizationId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ObservationInputDto)
  observations?: ObservationInputDto[];
}

export class CreateEncounterDto {
  @IsUUID()
  patientId!: string;

  @IsUUID()
  visitId!: string;

  @IsOptional()
  @IsUUID()
  coverageId?: string;

  @IsIn(['OUTPATIENT', 'INPATIENT', 'EMERGENCY', 'DAY_CASE'])
  class!: string;

  @IsString()
  facilityId!: string;

  @IsString()
  clinician!: string;

  @ValidateNested()
  @Type(() => PeriodDto)
  period!: PeriodDto;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DiagnosisInputDto)
  diagnoses?: DiagnosisInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ServiceLineInputDto)
  serviceLines?: ServiceLineInputDto[];
}

export class UpdateEncounterDto {
  @IsOptional()
  @IsUUID()
  coverageId?: string | null;

  @IsOptional()
  @IsIn(['OUTPATIENT', 'INPATIENT', 'EMERGENCY', 'DAY_CASE'])
  class?: string;

  @IsOptional()
  @IsString()
  facilityId?: string;

  @IsOptional()
  @IsString()
  clinician?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PeriodDto)
  period?: PeriodDto;
}

export class ReplaceDiagnosesDto {
  @IsArray()
  @ArrayMinSize(0)
  @ValidateNested({ each: true })
  @Type(() => DiagnosisInputDto)
  diagnoses!: DiagnosisInputDto[];
}

export class ReplaceServiceLinesDto {
  @IsArray()
  @ArrayMinSize(0)
  @ValidateNested({ each: true })
  @Type(() => ServiceLineInputDto)
  serviceLines!: ServiceLineInputDto[];
}
