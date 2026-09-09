import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

export class RunEligibilityDto {
  @IsOptional()
  @IsBoolean()
  force = false;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class ResolveEligibilityDto {
  @IsUUID()
  candidateId: string;

  @IsOptional()
  @IsString()
  note = '';
}

export class BypassEligibilityDto {
  @IsString()
  @MinLength(5)
  justification: string;

  @IsString()
  @MinLength(1)
  authorizedBy: string;

  @IsIn(['EMERGENCY'])
  visitType: 'EMERGENCY';
}

export class ResolveReviewDto {
  @IsIn(['ACCEPT', 'OVERRIDE', 'ESCALATE', 'REJECT'])
  decision: 'ACCEPT' | 'OVERRIDE' | 'ESCALATE' | 'REJECT';

  @IsString()
  @MinLength(3)
  explanation: string;
}
