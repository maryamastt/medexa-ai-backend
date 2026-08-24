import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class PatientNameDto {
  @ApiPropertyOptional({ example: 'Amina Al Mansoori' })
  @IsOptional()
  @IsString()
  text?: string;
}

export class PatientIdentifierDto {
  @ApiProperty({ example: 'EMIRATES_ID' })
  @IsString()
  type!: string;

  @ApiProperty({ example: '784-1990-1234567-1' })
  @IsString()
  value!: string;
}

export class PatientIngestDto {
  @ApiPropertyOptional({
    description: '15-digit UAE Emirates ID (e.g. 784-1990-1234567-1)',
    example: '784-1990-1234567-1',
  })
  @IsOptional()
  @IsString()
  emiratesId?: string;

  @ApiPropertyOptional({ example: '784-1990-1234567-1' })
  @IsOptional()
  @IsString()
  emirates_id?: string;

  @ApiPropertyOptional({ type: () => PatientNameDto })
  @IsOptional()
  name?: PatientNameDto;

  @ApiPropertyOptional({ example: 'Amina Al Mansoori' })
  @IsOptional()
  @IsString()
  fullName?: string;

  @ApiPropertyOptional({ example: 'Amina Al Mansoori' })
  @IsOptional()
  @IsString()
  full_name?: string;

  @ApiPropertyOptional({ example: '1990-01-15' })
  @IsOptional()
  @IsString()
  birthDate?: string;

  @ApiPropertyOptional({ example: '1990-01-15' })
  @IsOptional()
  @IsString()
  date_of_birth?: string;

  @ApiPropertyOptional({ example: 'FEMALE', enum: ['MALE', 'FEMALE', 'OTHER', 'UNKNOWN'] })
  @IsOptional()
  @IsString()
  gender?: string;

  @ApiPropertyOptional({ example: 'MRN-882100' })
  @IsOptional()
  @IsString()
  mrn?: string;

  @ApiPropertyOptional({ example: 'ARE' })
  @IsOptional()
  nationality?: any;

  @ApiPropertyOptional({ example: '+971501234567' })
  @IsOptional()
  @IsString()
  contactPhone?: string;

  @ApiPropertyOptional({ example: '+971501234567' })
  @IsOptional()
  @IsString()
  contact_phone?: string;

  @ApiPropertyOptional({ example: 'amina@example.ae' })
  @IsOptional()
  @IsString()
  contactEmail?: string;

  @ApiPropertyOptional({ example: 'amina@example.ae' })
  @IsOptional()
  @IsString()
  contact_email?: string;

  @ApiPropertyOptional({ example: 'Dubai' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'SCRIBE', enum: ['SCRIBE', 'HIS_INGEST', 'PORTAL', 'MANUAL'] })
  @IsOptional()
  @IsString()
  source?: string;

  @ApiPropertyOptional({ type: [PatientIdentifierDto] })
  @IsOptional()
  identifiers?: PatientIdentifierDto[];
}
