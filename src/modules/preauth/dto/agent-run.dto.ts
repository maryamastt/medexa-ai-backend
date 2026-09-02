import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { AgentMode } from '../constants/agent-mode';

/**
 * Typed agent input — finding H26.
 *
 * The previous signature was `runAgent(@Body() body: Record<string, unknown>)`
 * and the service coerced fields with `String(...)` and `Boolean(...)`. That
 * made `{"submit":true,"hitlConfirmed":true,"mode":"Autonomous"}` a complete
 * payer-submission instruction assembled from caller strings.
 *
 * Note what is *absent* here: there is no `hitlConfirmed` and no `mode`.
 *   - Approval is a server-side record written by a reviewer (C4).
 *   - The agent's mode is its earned trust level, read from the graduation
 *     table per (agent, payer) — not something a caller declares. A requested
 *     mode may only ever *narrow* authority, never widen it.
 */
export class AgentRunDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceOrderId!: string;

  @ApiPropertyOptional({
    enum: AgentMode,
    description:
      'Optional ceiling on authority. Ignored if it would exceed the trust ' +
      'level the agent has actually earned for this payer.',
  })
  @IsOptional()
  @IsEnum(AgentMode)
  requestedMode?: AgentMode;

  @ApiPropertyOptional({ description: 'Draft the medical-necessity narrative in this run.' })
  @IsOptional()
  @IsBoolean()
  draftNarrative?: boolean;

  @ApiPropertyOptional({ description: 'Build the FHIR + PriorRequest packet in this run.' })
  @IsOptional()
  @IsBoolean()
  buildPacket?: boolean;

  @ApiPropertyOptional({
    description:
      'Attempt submission. Still requires AUTONOMOUS trust, a recorded human ' +
      'approval, and the preauth:submit scope — this flag only expresses intent.',
  })
  @IsOptional()
  @IsBoolean()
  attemptSubmit?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  payer?: string;

  @ApiPropertyOptional({ description: 'Plan only; execute nothing. Returns the validated plan.' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** Step Functions activity dispatch. Tenancy comes from the caller's token. */
export class ActivityRunDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  activity!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  serviceOrderId!: string;

  @ApiPropertyOptional({ description: 'Step Functions task token for waitForTaskToken gates.' })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  taskToken?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  decisionXml?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  payerDecision?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  authorizationNumber?: string;
}
