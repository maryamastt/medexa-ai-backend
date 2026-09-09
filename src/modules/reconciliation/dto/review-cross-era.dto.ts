import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString } from 'class-validator';

export class ReviewCrossEraSuggestionDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  @IsString()
  @IsNotEmpty()
  suggestionId!: string;

  @ApiProperty({ enum: ['accept', 'reject'] })
  @IsIn(['accept', 'reject', 'accepted', 'rejected'])
  decision!: 'accept' | 'reject' | 'accepted' | 'rejected';
}
