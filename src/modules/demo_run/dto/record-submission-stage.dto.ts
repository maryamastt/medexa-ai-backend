import { IsIn, IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class RecordSubmissionStageDto {
  @IsIn(['scrub', 'submit', 'ack'])
  stage!: 'scrub' | 'submit' | 'ack';

  @IsOptional()
  passed?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  blockers?: number;

  @IsOptional()
  @IsUUID()
  submissionId?: string | null;
}
