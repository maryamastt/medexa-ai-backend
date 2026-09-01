import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  CloudWatchClient,
  PutMetricDataCommand,
} from '@aws-sdk/client-cloudwatch';

export type PreauthMetricName =
  | 'preauth_assess_total'
  | 'preauth_assess_recommendation'
  | 'preauth_review_total'
  | 'preauth_submit_total'
  | 'preauth_submit_blocked'
  | 'preauth_decision_ingest_total'
  | 'preauth_review_sla_breach'
  | 'preauth_narrative_draft_total'
  | 'preauth_narrative_injection_redaction';

export interface PreauthMetricEvent {
  name: PreauthMetricName;
  tenantId: string;
  dimensions?: Record<string, string | number | boolean | null | undefined>;
  value?: number;
}

/**
 * Domain metrics spine (IMPROVEMENTS #16).
 *
 * Emits structured logs always; optionally forwards counters to CloudWatch when
 * PREAUTH_METRICS_CLOUDWATCH=true and AWS credentials are present.
 */
@Injectable()
export class PreauthMetricsService {
  private readonly logger = new Logger(PreauthMetricsService.name);
  private readonly counters = new Map<string, number>();
  private readonly cloudWatchEnabled =
    String(process.env.PREAUTH_METRICS_CLOUDWATCH ?? '').toLowerCase() === 'true';

  constructor(@Optional() private readonly cloudWatch?: CloudWatchClient) {}

  record(event: PreauthMetricEvent): void {
    const value = event.value ?? 1;
    const key = this.counterKey(event);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);

    this.logger.log(
      JSON.stringify({
        metric: event.name,
        tenantId: event.tenantId,
        value,
        dimensions: event.dimensions ?? {},
      }),
    );

    void this.emitCloudWatch(event, value);
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counters.entries());
  }

  reset(): void {
    this.counters.clear();
  }

  private counterKey(event: PreauthMetricEvent): string {
    const dims = Object.entries(event.dimensions ?? {})
      .filter(([, v]) => v !== undefined && v !== null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    return dims ? `${event.name}|${dims}` : event.name;
  }

  private async emitCloudWatch(
    event: PreauthMetricEvent,
    value: number,
  ): Promise<void> {
    if (!this.cloudWatchEnabled || !this.cloudWatch) return;
    const namespace = process.env.PREAUTH_METRICS_NAMESPACE ?? 'Medexa/Preauth';
    const dimensions = [
      { Name: 'TenantId', Value: event.tenantId },
      ...Object.entries(event.dimensions ?? {})
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([Name, Value]) => ({ Name, Value: String(Value) })),
    ];
    try {
      await this.cloudWatch.send(
        new PutMetricDataCommand({
          Namespace: namespace,
          MetricData: [
            {
              MetricName: event.name,
              Value: value,
              Unit: 'Count',
              Dimensions: dimensions,
            },
          ],
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`CloudWatch metric emit failed: ${msg}`);
    }
  }
}
