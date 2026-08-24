import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString } from 'class-validator';

export class SoapSubjectiveDto {
  @ApiPropertyOptional() @IsOptional() @IsString() chiefComplaint?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() historyOfIllness?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() pastMedicalHistory?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() medications?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() allergies?: string;
}

export class SoapObjectiveDto {
  @ApiPropertyOptional() @IsOptional() @IsString() vitalSigns?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() physicalExam?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() labResults?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() imaging?: string;
}

export class SoapAssessmentDto {
  @ApiPropertyOptional() @IsOptional() @IsString() diagnosis?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() findings?: string;
}

export class SoapPlanDto {
  @ApiPropertyOptional() @IsOptional() @IsString() treatment?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() followUp?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() medications?: string;
}

export class UpdateSoapNoteDto {
  @ApiPropertyOptional({ type: SoapSubjectiveDto })
  @IsOptional()
  @IsObject()
  subjective?: SoapSubjectiveDto;

  @ApiPropertyOptional({ type: SoapObjectiveDto })
  @IsOptional()
  @IsObject()
  objective?: SoapObjectiveDto;

  @ApiPropertyOptional({ type: SoapAssessmentDto })
  @IsOptional()
  @IsObject()
  assessment?: SoapAssessmentDto;

  @ApiPropertyOptional({ type: SoapPlanDto })
  @IsOptional()
  @IsObject()
  plan?: SoapPlanDto;
}
