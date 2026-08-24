import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsUUID } from 'class-validator';
import { ScribeSessionType } from '../ambient-listening.enums';

export class StartScribeSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  patientId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clinicianId!: string;

  @ApiProperty({ enum: ScribeSessionType })
  @IsIn(Object.values(ScribeSessionType))
  sessionType!: ScribeSessionType;
}
