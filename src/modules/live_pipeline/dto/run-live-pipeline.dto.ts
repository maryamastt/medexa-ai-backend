import { IsOptional, IsString } from 'class-validator';

export class RunLivePipelineDto {
  @IsString()
  scenario!: string;

  @IsOptional()
  @IsString()
  tenantId?: string;
}
