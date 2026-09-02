import { Inject, Injectable } from '@nestjs/common';
import {
  GetMetricDataCommand,
  type CloudWatchClient,
  type MetricDataQuery,
} from '@aws-sdk/client-cloudwatch';

export const CLOUDWATCH_CLIENT = Symbol('CLOUDWATCH_CLIENT');

type MetricDefinition = {
  id: string;
  namespace: string;
  metricName: string;
  stat: 'Average' | 'Sum' | 'Maximum';
  dimensions: Record<string, string | undefined>;
};

@Injectable()
export class OpsMetricsService {
  constructor(
    @Inject(CLOUDWATCH_CLIENT)
    private readonly cloudWatch: CloudWatchClient,
  ) {}

  async getSummary(windowMinutes = 15) {
    const endTime = new Date();
    const startTime = new Date(endTime.getTime() - windowMinutes * 60_000);
    const definitions = metricDefinitions();
    const queries = definitions
      .filter((definition) =>
        Object.values(definition.dimensions).every(Boolean),
      )
      .map(toMetricQuery);
    const response =
      queries.length === 0
        ? { MetricDataResults: [] }
        : await this.cloudWatch.send(
            new GetMetricDataCommand({
              StartTime: startTime,
              EndTime: endTime,
              ScanBy: 'TimestampDescending',
              MetricDataQueries: queries,
            }),
          );
    const values = new Map(
      (response.MetricDataResults ?? []).map((result) => [
        result.Id,
        result.Values ?? [],
      ]),
    );

    return {
      generatedAt: endTime.toISOString(),
      windowMinutes,
      metrics: Object.fromEntries(
        definitions.map((definition) => [
          definition.id,
          summarize(values.get(definition.id) ?? [], definition.stat),
        ]),
      ),
    };
  }
}

function metricDefinitions(): MetricDefinition[] {
  const apiId = process.env.OPS_API_ID;
  const cluster = process.env.OPS_ECS_CLUSTER;
  const taskFamily = process.env.OPS_ECS_TASK_FAMILY;
  const loadBalancer = process.env.OPS_ALB_FULL_NAME;
  const targetGroup = process.env.OPS_TARGET_GROUP_FULL_NAME;
  return [
    {
      id: 'apiRequests',
      namespace: 'AWS/ApiGateway',
      metricName: 'Count',
      stat: 'Sum',
      dimensions: { ApiId: apiId },
    },
    {
      id: 'api4xx',
      namespace: 'AWS/ApiGateway',
      metricName: '4xx',
      stat: 'Sum',
      dimensions: { ApiId: apiId },
    },
    {
      id: 'api5xx',
      namespace: 'AWS/ApiGateway',
      metricName: '5xx',
      stat: 'Sum',
      dimensions: { ApiId: apiId },
    },
    {
      id: 'apiLatencyMs',
      namespace: 'AWS/ApiGateway',
      metricName: 'Latency',
      stat: 'Average',
      dimensions: { ApiId: apiId },
    },
    {
      id: 'ecsCpuUnits',
      namespace: 'ECS/ContainerInsights',
      metricName: 'CpuUtilized',
      stat: 'Average',
      dimensions: { ClusterName: cluster, TaskDefinitionFamily: taskFamily },
    },
    {
      id: 'ecsMemoryMb',
      namespace: 'ECS/ContainerInsights',
      metricName: 'MemoryUtilized',
      stat: 'Average',
      dimensions: { ClusterName: cluster, TaskDefinitionFamily: taskFamily },
    },
    {
      id: 'unhealthyTargets',
      namespace: 'AWS/ApplicationELB',
      metricName: 'UnHealthyHostCount',
      stat: 'Maximum',
      dimensions: { LoadBalancer: loadBalancer, TargetGroup: targetGroup },
    },
    {
      id: 'auroraCapacity',
      namespace: 'AWS/RDS',
      metricName: 'ServerlessDatabaseCapacity',
      stat: 'Average',
      dimensions: { DBClusterIdentifier: 'database-1' },
    },
    {
      id: 'auroraConnections',
      namespace: 'AWS/RDS',
      metricName: 'DatabaseConnections',
      stat: 'Average',
      dimensions: { DBClusterIdentifier: 'database-1' },
    },
  ];
}

function toMetricQuery(definition: MetricDefinition): MetricDataQuery {
  return {
    Id: definition.id,
    ReturnData: true,
    MetricStat: {
      Period: 60,
      Stat: definition.stat,
      Metric: {
        Namespace: definition.namespace,
        MetricName: definition.metricName,
        Dimensions: Object.entries(definition.dimensions).map(
          ([Name, Value]) => ({ Name, Value: Value! }),
        ),
      },
    },
  };
}

function summarize(values: number[], stat: MetricDefinition['stat']) {
  if (values.length === 0) return null;
  if (stat === 'Sum') return values.reduce((sum, value) => sum + value, 0);
  if (stat === 'Maximum') return Math.max(...values);
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
