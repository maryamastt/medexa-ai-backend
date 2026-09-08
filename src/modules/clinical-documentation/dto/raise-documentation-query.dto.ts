import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { DOCUMENTATION_QUERY_REASONS } from '../documentation-query.constants';

export class RaiseDocumentationQueryDto {
  @IsString()
  @IsIn([...DOCUMENTATION_QUERY_REASONS])
  reason!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  question!: string;
}
