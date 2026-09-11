import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

/**
 * `POST /orders/{orderId}/authorization/documents` body — API Spec §5.6.
 *
 * The specification's shape exactly: `{ documentId, satisfiesRequirement }`.
 * `satisfiesRequirement` is the requirement's `name` as it appeared in the
 * response's `missingDocuments` — the client echoes back the label it was shown
 * rather than an internal id, so it can only ever close a gap the agent raised.
 */
export class AttachDocumentDto {
  @ApiProperty({ description: 'Id of an already-uploaded supporting document' })
  @IsUUID()
  documentId!: string;

  @ApiProperty({
    description:
      "The requirement's `name` from missingDocuments, e.g. 'Prior ultrasound report'",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  satisfiesRequirement!: string;
}
