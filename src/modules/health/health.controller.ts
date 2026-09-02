import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService, HealthIndicatorResult } from '@nestjs/terminus';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { RedisClient } from '../../infrastructure/cache/redis.client';
import { Public } from '../../common/decorators/public.decorator';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisClient,
  ) {}

  @Get()
  @Public()
  @HealthCheck()
  check() {
    return this.health.check([
      async (): Promise<HealthIndicatorResult> => {
        if (!this.prisma.enabled) {
          return { prisma: { status: 'up', configured: false } };
        }
        try {
          await this.prisma.ping();
          return { prisma: { status: 'up', configured: true } };
        } catch (err) {
          return {
            prisma: {
              status: 'down',
              configured: true,
              message: err instanceof Error ? err.message : String(err),
            },
          };
        }
      },
      async (): Promise<HealthIndicatorResult> => {
        if (!this.redis.configured) {
          return { redis: { status: 'up', configured: false } };
        }
        try {
          const ok = await this.redis.ping();
          return { redis: { status: ok ? 'up' : 'down', configured: true } };
        } catch (err) {
          return {
            redis: {
              status: 'down',
              configured: true,
              message: err instanceof Error ? err.message : String(err),
            },
          };
        }
      },
    ]);
  }

  @Get('ready')
  @Public()
  ready() {
    return {
      status: 'ok',
      service: 'node-medexa-backend',
      ai: 'amazon-bedrock-claude',
      region: process.env.AWS_REGION ?? 'me-central-1',
      prisma: this.prisma.enabled,
      redis: this.redis.configured,
    };
  }
}
