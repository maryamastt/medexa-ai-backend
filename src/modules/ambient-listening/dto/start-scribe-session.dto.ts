import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import { ScribeLocale, ScribeSessionType } from '../ambient-listening.enums';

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

  /** WP-161 consent evidence reference (required before recording). */
  @ApiProperty({
    description: 'WP-161 consent reference proving recording consent was captured',
    example: 'consent-op-0192a3b4-c5d6-7890-abcd-ef1234567890',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  consentReference!: string;

  @ApiPropertyOptional({ enum: ScribeLocale, default: ScribeLocale.EN })
  @IsIn(Object.values(ScribeLocale))
  locale: ScribeLocale = ScribeLocale.EN;
}
