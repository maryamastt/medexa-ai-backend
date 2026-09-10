import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID } from 'class-validator';

export enum ComplaintCategory {
  DENIAL_OF_COVERAGE = 'Denial of coverage',
  REJECTION_OF_CLAIM = 'Rejection of claim',
  DOCUMENTATION_ACCURACY = 'Documentation accuracy',
  DELAY_IN_PROCESS = 'Delay in process',
  ADMINISTRATIVE_OR_OPERATIONAL = 'Administrative or operational',
  PRODUCT_DISSATISFACTION = 'Product dissatisfaction',
  POLICY_TERMS_CHANGE = 'Policy terms change',
  STAFF_SERVICE = 'Staff service',
}

export enum ComplaintIntakeSource {
  MANUAL = 'MANUAL',
  DHIC = 'DHIC',
}

export class CreateComplaintDto {
  @ApiPropertyOptional({ description: 'Related case ID', example: 'd3b07384-d113-4603-9c0e-69d663e636b0' })
  @IsOptional()
  @IsUUID()
  caseId?: string;

  @ApiProperty({ description: 'Category of complaint', enum: ComplaintCategory, example: 'Denial of coverage' })
  @IsNotEmpty()
  @IsString()
  category!: string;

  @ApiProperty({ description: 'Detailed narrative of the complaint', example: 'Payer rejected coverage without citing mandatory DHA policy guidelines.' })
  @IsNotEmpty()
  @IsString()
  detail!: string;

  @ApiPropertyOptional({ description: 'Intake source of the complaint', enum: ComplaintIntakeSource, default: ComplaintIntakeSource.MANUAL })
  @IsOptional()
  @IsEnum(ComplaintIntakeSource)
  intakeSource?: ComplaintIntakeSource;
}
