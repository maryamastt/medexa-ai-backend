import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class EscalateComplaintDto {
  @ApiPropertyOptional({ description: 'Reason for escalating complaint to formal DHIC grievance', example: 'Internal remedies exhausted after 30 days.' })
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional({ description: 'Additional notes or evidence references', example: 'Attached formal escalation documentation pack.' })
  @IsOptional()
  @IsString()
  notes?: string;
}
