import { IsIn, IsOptional, IsUUID } from 'class-validator';

export class FacilityListQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  active?: 'true' | 'false';
}

export class CoverageListQueryDto {
  @IsUUID()
  patientId: string;
}
