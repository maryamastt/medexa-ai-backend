import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID } from 'class-validator';

export class AttestSoapNoteDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clinicianId!: string;

  @ApiPropertyOptional({ description: 'Optional licence id recorded on note' })
  @IsOptional()
  @IsString()
  signerLicenceId?: string;
}
