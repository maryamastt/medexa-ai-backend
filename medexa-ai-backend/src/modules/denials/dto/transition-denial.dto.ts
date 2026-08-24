import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { AppealStatus } from '../denials.enums';

export class TransitionDenialDto {
  @ApiProperty({ enum: AppealStatus })
  @IsIn(Object.values(AppealStatus))
  status!: AppealStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;
}
