import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { ResolutionCategoryKey } from '../../rules/constants/rule-enums';

/**
 * Human review actions (WP-69). The vocabulary is closed: a reviewer approves,
 * overrides the agent, or escalates. There is no "confirm" that simply asserts
 * a prior state — that was the shape of finding C4.
 */
export enum ReviewAction {
  APPROVE = 'Approve',
  /** Reviewer disagrees with the agent's determination and records why. */
  OVERRIDE = 'Override',
  ESCALATE = 'Escalate',
  REJECT = 'Reject',
}

export class ReviewDecisionDto {
  @ApiProperty({ enum: ReviewAction })
  @IsEnum(ReviewAction)
  action!: ReviewAction;

  /**
   * Mandatory on OVERRIDE. This is not bureaucracy: the resolution category is
   * the training signal the L3 divergence loop learns from, so an override
   * without one is a lost lesson.
   */
  @ApiPropertyOptional({ enum: ResolutionCategoryKey })
  @IsOptional()
  @IsEnum(ResolutionCategoryKey)
  resolutionCategory?: ResolutionCategoryKey;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  /**
   * Optimistic concurrency (API Spec — If-Match / ETag). Two reviewers opening
   * the same case cannot both approve a stale assessment.
   */
  @ApiPropertyOptional({ description: 'Assessment version this decision was made against.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  /** Present when the review is resolving a Step Functions waitForTaskToken gate. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  taskToken?: string;
}
