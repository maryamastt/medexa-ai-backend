import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export class OpsLogQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  sinceMinutes = 15;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 100;
}
