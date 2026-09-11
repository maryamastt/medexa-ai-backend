import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID } from 'class-validator';

export class CreateHicalDto {
  @ApiPropertyOptional({ description: 'Originating recovery case ID' })
  @IsOptional()
  @IsUUID()
  recoveryCaseId?: string;

  @ApiPropertyOptional({ description: 'Originating denial case ID' })
  @IsOptional()
  @IsUUID()
  denialCaseId?: string;

  @ApiPropertyOptional({ description: 'Governing statutory law reference', default: 'Law 11/2013' })
  @IsOptional()
  @IsString()
  lawReference?: string;
}
