import { Inject, Injectable } from '@nestjs/common';
import { type CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import {
  FilterLogEventsCommand,
  type CloudWatchLogsClient,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  CLOUDWATCH_CLIENT,
  OpsMetricsService,
} from './services/ops-metrics.service';

export { CLOUDWATCH_CLIENT };
export const CLOUDWATCH_LOGS_CLIENT = Symbol('CLOUDWATCH_LOGS_CLIENT');

@Injectable()
export class OpsService {
  private readonly metrics: OpsMetricsService;

  constructor(
    @Inject(CLOUDWATCH_CLIENT)
    cloudWatch: CloudWatchClient,
    @Inject(CLOUDWATCH_LOGS_CLIENT)
    private readonly logs: CloudWatchLogsClient,
  ) {
    this.metrics = new OpsMetricsService(cloudWatch);
  }

  async getSummary(windowMinutes = 15) {
    return this.metrics.getSummary(windowMinutes);
  }

  async getLogs(sinceMinutes: number, limit: number) {
    const response = await this.logs.send(
      new FilterLogEventsCommand({
        logGroupName: process.env.OPS_LOG_GROUP ?? '/medexa/dev/api',
        startTime: Date.now() - sinceMinutes * 60_000,
        limit,
        interleaved: true,
      }),
    );
    return {
      generatedAt: new Date().toISOString(),
      events: (response.events ?? []).map((event) => {
        const raw = event.message ?? '';
        return {
          timestamp: event.timestamp
            ? new Date(event.timestamp).toISOString()
            : null,
          level: detectLevel(raw),
          correlationId: extractCorrelationId(raw),
          message: sanitizeLogMessage(raw),
        };
      }),
    };
  }
}

export function sanitizeLogMessage(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /\b(authorization|password|secret|token|database_url|phi_encryption_key|phi_hmac_key)\b\s*[:=]\s*[^,\s}]+/gi,
      '$1=[REDACTED]',
    )
    .replace(
      /\b(patient|claim|member|emirates)[_-]?(id|number)\b\s*[:=]\s*[^,\s}]+/gi,
      '$1_$2=[REDACTED]',
    )
    .slice(0, 1200);
}

function detectLevel(message: string): string {
  const match = message.match(/\b(ERROR|WARN|DEBUG|VERBOSE|LOG|INFO)\b/i);
  return match?.[1]?.toUpperCase() ?? 'INFO';
}

function extractCorrelationId(message: string): string | null {
  return (
    message.match(
      /\b(?:correlationId|correlation_id|x-correlation-id)\b\s*[:=]\s*["']?([A-Za-z0-9-]{8,80})/i,
    )?.[1] ?? null
  );
}
