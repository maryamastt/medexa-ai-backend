import { Module } from '@nestjs/common';
import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { OpsAuthGuard } from './ops-auth.guard';
import { OpsController } from './ops.controller';
import {
  CLOUDWATCH_CLIENT,
  CLOUDWATCH_LOGS_CLIENT,
  OpsService,
} from './ops.service';

@Module({
  controllers: [OpsController],
  providers: [
    OpsAuthGuard,
    OpsService,
    {
      provide: CLOUDWATCH_CLIENT,
      useFactory: () =>
        new CloudWatchClient({ region: process.env.AWS_REGION ?? 'us-east-1' }),
    },
    {
      provide: CLOUDWATCH_LOGS_CLIENT,
      useFactory: () =>
        new CloudWatchLogsClient({
          region: process.env.AWS_REGION ?? 'us-east-1',
        }),
    },
  ],
})
export class OpsModule {}
