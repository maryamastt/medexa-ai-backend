import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthCheckService) {}

  @Get()
  @HealthCheck()
  check() {
    return this.health.check([]);
  }

  @Get('ready')
  ready() {
    return {
      status: 'ok',
      service: 'node-medexa-backend',
      ai: 'amazon-bedrock-claude',
      region: process.env.AWS_REGION ?? 'me-central-1',
    };
  }
}
