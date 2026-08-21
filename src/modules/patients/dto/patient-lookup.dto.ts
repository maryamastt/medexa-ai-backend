import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class PatientLookupDto {
  @ApiPropertyOptional({ example: 'EMIRATES_ID', default: 'EMIRATES_ID' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ example: '784-1990-1234567-1' })
  @IsOptional()
  @IsString()
  value?: string;

  @ApiPropertyOptional({ example: 'tok_9f83a8b2c1d0' })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({ example: 'MRN-882100' })
  @IsOptional()
  @IsString()
  mrn?: string;
}

export class PatientReidentifyDto {
  @ApiProperty({
    description: 'Audited clinical or operational reason for re-identifying PHI in cleartext',
    example: 'Direct clinical care coordination during patient transfer',
  })
  @IsString()
  purpose!: string;
}
