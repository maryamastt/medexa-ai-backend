import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateServiceOrderDto {
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  idempotencyKey?: string;
}
