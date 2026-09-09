import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Placing a service order — the act WP-173 makes pre-authorization hang off.
 *
 * ── What is deliberately absent ────────────────────────────────────────────
 * There is no `authRequirement` field, and there will not be one. The schema
 * defaults it to `UnableToDetermine` and `releaseState` to `Blocked`, which is
 * exactly right: an order is *blocked by default and released on a
 * determination, never released and later restrained*. Letting a caller assert
 * the requirement at intake would reproduce the defect the demo bootstrap
 * already has, where the answer is written from a profile flag and Step 1 never
 * actually runs.
 *
 * The requirement is Step 1's to decide, from the policy table, after the order
 * exists.
 */
export class CreateServiceOrderDto {
  @ApiProperty({
    example: '74177',
    description:
      'CPT / service code. This is the key the WP-62 policy lookup reads, ' +
      'together with the payer resolved from the visit coverage.',
  })
  @IsString()
  @MaxLength(32)
  code!: string;

  @ApiProperty({ example: 'CT abdomen and pelvis with contrast' })
  @IsString()
  @MaxLength(600)
  description!: string;

  @ApiPropertyOptional({
    description: 'When the clinician placed the order. Defaults to now.',
  })
  @IsOptional()
  @IsISO8601()
  orderedAt?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  units?: number;

  @ApiPropertyOptional({
    description:
      'Existing encounter to attach the order to. Omit and one is opened on ' +
      'the visit — an order cannot exist without an encounter.',
  })
  @IsOptional()
  @IsString()
  encounterId?: string;
}
