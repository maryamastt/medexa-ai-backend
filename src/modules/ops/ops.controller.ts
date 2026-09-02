import {
  Controller,
  Get,
  Header,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Public } from '../../common/decorators/public.decorator';
import { OPS_DASHBOARD_HTML } from './dashboard/ops-dashboard';
import { OpsListQueryDto } from './dto/ops-list-query.dto';
import { OpsAuthGuard } from './ops-auth.guard';
import { OpsLogQueryDto } from './ops-log-query.dto';
import { OpsService } from './ops.service';
import { OpsActivityService } from './services/ops-activity.service';
import { OpsApiLogsService } from './services/ops-api-logs.service';
import { OpsMetricsService } from './services/ops-metrics.service';

const ECS_METADATA_HOST = '169.254.170.2';
const ECS_METADATA_PATH_PATTERN = /^\/v4\/[A-Za-z0-9-]+$/;
const ECS_SERVICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/;
const ECS_METADATA_TIMEOUT_MS = 500;

@Controller('ops')
@Public()
@UseGuards(OpsAuthGuard)
export class OpsController {
  constructor(
    private readonly ops: OpsService,
    private readonly metrics: OpsMetricsService,
    private readonly apiLogs: OpsApiLogsService,
    private readonly activity: OpsActivityService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  dashboard(): string {
    return OPS_DASHBOARD_HTML;
  }

  @Get('summary')
  summary() {
    return this.ops.getSummary();
  }

  @Get('logs')
  logs(@Query() query: OpsLogQueryDto) {
    return this.ops.getLogs(query.sinceMinutes, query.limit);
  }

  @Get('live')
  live(@Query() query: OpsListQueryDto) {
    return this.metrics.getSummary(query.windowMinutes);
  }

  @Get('api-logs')
  apiLogEvents(@Query() query: OpsListQueryDto) {
    return this.apiLogs.list(query);
  }

  @Get('agents')
  agents(@Query() query: OpsListQueryDto) {
    return this.activity.listAgents(query);
  }

  @Get('user-activity')
  userActivity(@Query() query: OpsListQueryDto) {
    return this.activity.listAuditEvents(query);
  }

  @Get('login-activity')
  loginActivity(@Query() query: OpsListQueryDto) {
    return this.activity.listLoginActivity(query);
  }

  @Get('environment')
  async environment() {
    return {
      generatedAt: new Date().toISOString(),
      deploymentEnvironment: this.value('DEPLOYMENT_ENVIRONMENT'),
      awsRegion: this.value('AWS_REGION'),
      ecsCluster: this.value('OPS_ECS_CLUSTER'),
      ecsService: await this.ecsServiceName(),
      ecsTaskFamily: this.value('OPS_ECS_TASK_FAMILY'),
      databaseAuthMode: this.databaseAuthMode(),
      releaseIdentifier: this.value('OPS_RELEASE_ID'),
      s3Configured: this.configured('S3_DOCUMENTS_BUCKET'),
      eventBridgeConfigured: this.configured('EVENT_BUS_NAME'),
      stepFunctionsConfigured: this.configured(
        'STEP_FUNCTIONS_STATE_MACHINE_ARN',
      ),
      bedrockSonnetModelConfigured: this.configured(
        'BEDROCK_SONNET_MODEL_ID',
      ),
      bedrockHaikuModelConfigured: this.configured('BEDROCK_HAIKU_MODEL_ID'),
    };
  }

  private async ecsServiceName(): Promise<string | null> {
    const taskMetadataUrl = this.ecsTaskMetadataUrl();
    if (!taskMetadataUrl) return null;

    const abortController = new AbortController();
    const timeout = setTimeout(
      () => abortController.abort(),
      ECS_METADATA_TIMEOUT_MS,
    );
    try {
      const response = await fetch(taskMetadataUrl, {
        signal: abortController.signal,
      });
      if (!response.ok) return null;

      const metadata: unknown = await response.json();
      if (metadata === null || typeof metadata !== 'object') return null;
      const serviceName = (metadata as Record<string, unknown>).ServiceName;
      return typeof serviceName === 'string' &&
        ECS_SERVICE_NAME_PATTERN.test(serviceName)
        ? serviceName
        : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  private ecsTaskMetadataUrl(): string | null {
    const metadataUri = this.value('ECS_CONTAINER_METADATA_URI_V4');
    if (!metadataUri) return null;

    try {
      const url = new URL(metadataUri);
      if (
        url.protocol !== 'http:' ||
        url.hostname !== ECS_METADATA_HOST ||
        (url.port !== '' && url.port !== '80') ||
        url.username !== '' ||
        url.password !== '' ||
        url.search !== '' ||
        url.hash !== '' ||
        !ECS_METADATA_PATH_PATTERN.test(url.pathname)
      ) {
        return null;
      }
      url.pathname = `${url.pathname}/task`;
      return url.toString();
    } catch {
      return null;
    }
  }

  private value(key: string): string | null {
    const value = this.config.get<string>(key);
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private configured(key: string): boolean {
    return this.value(key) !== null;
  }

  private databaseAuthMode(): 'iam' | 'password' | null {
    const mode = this.value('DB_AUTH_MODE');
    return mode === 'iam' || mode === 'password' ? mode : null;
  }
}
