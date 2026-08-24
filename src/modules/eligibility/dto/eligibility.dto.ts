import { IsIn, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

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
}

export class ResolveReviewDto {
  @IsIn(['ACCEPT', 'OVERRIDE', 'ESCALATE', 'REJECT'])
  decision: 'ACCEPT' | 'OVERRIDE' | 'ESCALATE' | 'REJECT';

  @IsString()
  @MinLength(3)
  explanation: string;
}
