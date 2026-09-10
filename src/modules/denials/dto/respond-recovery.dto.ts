import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export enum RecoveryAction {
  CONTEST = 'CONTEST',
  ACCEPT = 'ACCEPT',
  DISPUTE = 'DISPUTE',
}

export class RespondRecoveryDto {
  @ApiProperty({ description: 'Response action for the recovery case', enum: RecoveryAction, example: RecoveryAction.CONTEST })
  @IsNotEmpty()
  @IsEnum(RecoveryAction)
  action!: RecoveryAction;

  @ApiPropertyOptional({ description: 'Detailed response notes or justification', example: 'Clawback demand is unjustified based on prior approval auth-9921.' })
  @IsOptional()
  @IsString()
  responseNotes?: string;

  @ApiPropertyOptional({ description: 'List of evidence references or document links', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  evidenceRefs?: string[];
}
