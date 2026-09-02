import { GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { OpsService } from '../ops.service';
import { OpsMetricsService } from './ops-metrics.service';

const METRIC_ENV = [
  'OPS_API_ID',
  'OPS_ECS_CLUSTER',
  'OPS_ECS_TASK_FAMILY',
  'OPS_ALB_FULL_NAME',
  'OPS_TARGET_GROUP_FULL_NAME',
] as const;
const originalEnv = Object.fromEntries(
  METRIC_ENV.map((name) => [name, process.env[name]]),
);

afterEach(() => {
  jest.restoreAllMocks();
  for (const name of METRIC_ENV) {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('OpsMetricsService', () => {
  it('preserves CloudWatch query and aggregation behavior', async () => {
    process.env.OPS_API_ID = 'api-123';
    delete process.env.OPS_ECS_CLUSTER;
    delete process.env.OPS_ECS_TASK_FAMILY;
    delete process.env.OPS_ALB_FULL_NAME;
    delete process.env.OPS_TARGET_GROUP_FULL_NAME;
    const commands: GetMetricDataCommand[] = [];
    const cloudWatch = {
      send: jest.fn(async (command: GetMetricDataCommand) => {
        commands.push(command);
        return {
          MetricDataResults: [
            { Id: 'apiRequests', Values: [2, 3] },
            { Id: 'apiLatencyMs', Values: [10, 20] },
            { Id: 'auroraConnections', Values: [4, 6] },
          ],
        };
      }),
    };

    const result = await new OpsMetricsService(
      cloudWatch as never,
    ).getSummary(30);

    expect(commands).toHaveLength(1);
    expect(commands[0]).toBeInstanceOf(GetMetricDataCommand);
    expect(commands[0].input).toEqual(
      expect.objectContaining({
        ScanBy: 'TimestampDescending',
        MetricDataQueries: expect.arrayContaining([
          expect.objectContaining({ Id: 'apiRequests' }),
          expect.objectContaining({ Id: 'auroraConnections' }),
        ]),
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        windowMinutes: 30,
        metrics: expect.objectContaining({
          apiRequests: 5,
          apiLatencyMs: 15,
          auroraConnections: 5,
          ecsCpuUnits: null,
          unhealthyTargets: null,
        }),
      }),
    );
  });

  it('keeps OpsService.getSummary as a compatibility delegation', async () => {
    const expected = {
      generatedAt: '2026-08-27T12:00:00.000Z',
      windowMinutes: 45,
      metrics: { apiRequests: 7 },
    };
    const getSummary = jest
      .spyOn(OpsMetricsService.prototype, 'getSummary')
      .mockResolvedValue(expected as never);
    const service = new OpsService({ send: jest.fn() } as never, {
      send: jest.fn(),
    } as never);

    await expect(service.getSummary(45)).resolves.toBe(expected);
    expect(getSummary).toHaveBeenCalledWith(45);
  });
});
