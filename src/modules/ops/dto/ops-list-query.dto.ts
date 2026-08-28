import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class OpsListQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(129_600)
  windowMinutes = 120;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(599)
  status?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(599)
  minStatus?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  activityStatus?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 100;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}
