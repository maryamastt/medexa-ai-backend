import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { VisitType } from '../../eligibility/eligibility.types';

export class CreateVisitDto {
  @IsString() @MaxLength(64) emiratesId: string;
  @IsOptional() @IsUUID() coverageId?: string | null;
  /** Accepted for FE compatibility; self-pay is inferred from coverageId === null. */
  @IsOptional() @IsBoolean() selfPay?: boolean;
  @IsString() @MaxLength(128) facilityId: string;
  @IsString() @MaxLength(128) department: string;
  @IsIn(Object.values(VisitType)) visitType: VisitType;
  @IsString() @MaxLength(600) serviceType: string;
  @IsOptional() @IsIn(['MANUAL', 'APPOINTMENT', 'REFERRAL']) serviceContextSource = 'MANUAL';
}
