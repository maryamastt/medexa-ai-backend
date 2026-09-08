import { IsISO8601, IsOptional } from 'class-validator';

export class CompleteServiceOrderDto {
  /** Optional clinician-captured completion instant; server defaults to now. */
  @IsOptional()
  @IsISO8601()
  endedAt?: string;
}
