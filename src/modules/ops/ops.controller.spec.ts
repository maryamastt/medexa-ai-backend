import 'reflect-metadata';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { PUBLIC_ROUTE_KEY } from '../../common/decorators/public.decorator';
import { OpsListQueryDto } from './dto/ops-list-query.dto';
import { OpsAuthGuard } from './ops-auth.guard';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';
import { OpsActivityService } from './services/ops-activity.service';
import { OpsApiLogsService } from './services/ops-api-logs.service';
import { OpsMetricsService } from './services/ops-metrics.service';

type MockedMethod = ReturnType<typeof jest.fn>;

function createController(environment: Record<string, string | undefined> = {}) {
  const compatibility = {
    getSummary: jest.fn(),
    getLogs: jest.fn(),
  };
  const metrics = { getSummary: jest.fn() };
  const apiLogs = { list: jest.fn() };
  const activity = {
    listAgents: jest.fn(),
    listAuditEvents: jest.fn(),
    listLoginActivity: jest.fn(),
  };
  const config = {
    get: jest.fn((key: string) => environment[key]),
  };
  const controller = new OpsController(
    compatibility as unknown as OpsService,
    metrics as unknown as OpsMetricsService,
    apiLogs as unknown as OpsApiLogsService,
    activity as unknown as OpsActivityService,
    config as unknown as ConfigService,
  );

  return { controller, compatibility, metrics, apiLogs, activity };
}

describe('OpsController', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the dashboard and compatibility endpoints', async () => {
    const { controller, compatibility } = createController();
    (compatibility.getSummary as MockedMethod).mockResolvedValue({
      legacy: 'summary',
    });
    (compatibility.getLogs as MockedMethod).mockResolvedValue({
      legacy: 'logs',
    });

    expect(controller.dashboard()).toContain('<!doctype html>');
    await expect(controller.summary()).resolves.toEqual({ legacy: 'summary' });
    await expect(
      controller.logs({ sinceMinutes: 30, limit: 25 }),
    ).resolves.toEqual({ legacy: 'logs' });
    expect(compatibility.getLogs).toHaveBeenCalledWith(30, 25);
  });

  it('delegates live metrics with the transformed default window', async () => {
    const { controller, metrics } = createController();
    const query = plainToInstance(OpsListQueryDto, {});
    (metrics.getSummary as MockedMethod).mockResolvedValue({ live: true });

    await expect(controller.live(query)).resolves.toEqual({ live: true });
    expect(metrics.getSummary).toHaveBeenCalledWith(120);
    expect(query.windowMinutes).toBe(120);
    expect(query.limit).toBe(100);
  });

  it('forwards the validated list query to API logs', async () => {
    const { controller, apiLogs } = createController();
    const query = plainToInstance(OpsListQueryDto, {
      windowMinutes: '60',
      search: 'timeout',
      status: '503',
      limit: '20',
      cursor: 'next',
    });
    (apiLogs.list as MockedMethod).mockResolvedValue({ events: [] });

    await controller.apiLogEvents(query);

    expect(apiLogs.list).toHaveBeenCalledWith(query);
    expect(query).toMatchObject({
      windowMinutes: 60,
      search: 'timeout',
      status: 503,
      limit: 20,
      cursor: 'next',
    });
  });

  it.each([
    ['agents', 'listAgents'],
    ['userActivity', 'listAuditEvents'],
    ['loginActivity', 'listLoginActivity'],
  ])('delegates %s with the validated list query', async (route, method) => {
    const { controller, activity } = createController();
    const query = plainToInstance(OpsListQueryDto, {
      windowMinutes: '120',
      search: 'failed',
      activityStatus: 'Failed',
      limit: '40',
      cursor: 'signed',
    });
    const activityMethod =
      activity[method as keyof typeof activity] as MockedMethod;
    activityMethod.mockResolvedValue({ items: [] });

    await controller[
      route as 'agents' | 'userActivity' | 'loginActivity'
    ](query);

    expect(activityMethod).toHaveBeenCalledWith(query);
    expect(query.windowMinutes).toBe(120);
    expect(query.limit).toBe(40);
  });

  it('returns a valid ECS metadata service name with only allowlisted environment details', async () => {
    const environment = {
      DEPLOYMENT_ENVIRONMENT: 'staging',
      AWS_REGION: 'me-central-1',
      OPS_ECS_CLUSTER: 'medexa-cluster',
      OPS_ECS_TASK_FAMILY: 'medexa-api-task',
      ECS_CONTAINER_METADATA_URI_V4:
        'http://169.254.170.2/v4/01234567-89ab-cdef',
      DB_AUTH_MODE: 'iam',
      OPS_RELEASE_ID: 'release-2026-08-27',
      S3_DOCUMENTS_BUCKET: 'secret-bucket-name',
      EVENT_BUS_NAME: 'secret-event-bus',
      STEP_FUNCTIONS_STATE_MACHINE_ARN: 'arn:aws:states:secret',
      BEDROCK_SONNET_MODEL_ID: 'secret-sonnet-id',
      BEDROCK_HAIKU_MODEL_ID: 'secret-haiku-id',
      DATABASE_URL: 'postgresql://user:password@private-host/database',
      DB_USER: 'database-user',
      DB_PASSWORD: 'database-password',
      OPS_ADMIN_PASSWORD: 'admin-password',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
    };
    const { controller } = createController(environment);
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        ServiceName: 'medexa-api',
        TaskARN: 'secret-task-arn',
        Containers: [{ Name: 'secret-container' }],
      }),
    } as Response);

    const result = await controller.environment();

    expect(Object.keys(result).sort()).toEqual(
      [
        'awsRegion',
        'bedrockHaikuModelConfigured',
        'bedrockSonnetModelConfigured',
        'databaseAuthMode',
        'deploymentEnvironment',
        'ecsCluster',
        'ecsService',
        'ecsTaskFamily',
        'eventBridgeConfigured',
        'generatedAt',
        'releaseIdentifier',
        's3Configured',
        'stepFunctionsConfigured',
      ].sort(),
    );
    expect(result).toMatchObject({
      deploymentEnvironment: 'staging',
      awsRegion: 'me-central-1',
      ecsCluster: 'medexa-cluster',
      ecsService: 'medexa-api',
      ecsTaskFamily: 'medexa-api-task',
      databaseAuthMode: 'iam',
      releaseIdentifier: 'release-2026-08-27',
      s3Configured: true,
      eventBridgeConfigured: true,
      stepFunctionsConfigured: true,
      bedrockSonnetModelConfigured: true,
      bedrockHaikuModelConfigured: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://169.254.170.2/v4/01234567-89ab-cdef/task',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(new Date(result.generatedAt).toISOString()).toBe(result.generatedAt);

    const serialized = JSON.stringify(result);
    for (const secret of [
      'secret-bucket-name',
      'secret-event-bus',
      'arn:aws:states:secret',
      'secret-sonnet-id',
      'secret-haiku-id',
      'postgresql://user:password@private-host/database',
      'database-user',
      'database-password',
      'admin-password',
      'aws-secret',
      'secret-task-arn',
      'secret-container',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('returns a null service name without an ECS metadata URI', async () => {
    const { controller } = createController();
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(controller.environment()).resolves.toMatchObject({
      ecsService: null,
      s3Configured: false,
      eventBridgeConfigured: false,
      stepFunctionsConfigured: false,
      bedrockSonnetModelConfigured: false,
      bedrockHaikuModelConfigured: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a null service name when ECS metadata fetch fails', async () => {
    const { controller } = createController({
      ECS_CONTAINER_METADATA_URI_V4:
        'http://169.254.170.2/v4/01234567-89ab-cdef',
    });
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unavailable'));

    await expect(controller.environment()).resolves.toMatchObject({
      ecsService: null,
    });
  });

  it('returns a null service name for malformed ECS metadata', async () => {
    const { controller } = createController({
      ECS_CONTAINER_METADATA_URI_V4:
        'http://169.254.170.2/v4/01234567-89ab-cdef',
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ ServiceName: 'invalid service/name' }),
    } as Response);

    await expect(controller.environment()).resolves.toMatchObject({
      ecsService: null,
    });
  });

  it('rejects arbitrary metadata origins without fetching them', async () => {
    const { controller } = createController({
      ECS_CONTAINER_METADATA_URI_V4:
        'https://attacker.example/v4/01234567-89ab-cdef',
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');

    await expect(controller.environment()).resolves.toMatchObject({
      ecsService: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps every operations route public to app auth and Basic-Auth guarded', () => {
    expect(Reflect.getMetadata(PUBLIC_ROUTE_KEY, OpsController)).toBe(true);
    expect(Reflect.getMetadata(GUARDS_METADATA, OpsController)).toContain(
      OpsAuthGuard,
    );

    expect(Reflect.getMetadata(PATH_METADATA, OpsController)).toBe('ops');
    for (const [method, path] of [
      ['dashboard', '/'],
      ['summary', 'summary'],
      ['logs', 'logs'],
      ['live', 'live'],
      ['apiLogEvents', 'api-logs'],
      ['agents', 'agents'],
      ['userActivity', 'user-activity'],
      ['loginActivity', 'login-activity'],
      ['environment', 'environment'],
    ] as const) {
      const handler = OpsController.prototype[method];
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
        RequestMethod.GET,
      );
    }
  });
});
