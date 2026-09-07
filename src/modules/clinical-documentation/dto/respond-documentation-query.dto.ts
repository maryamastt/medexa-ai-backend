import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RespondDocumentationQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(16000)
  clarification!: string;
}
