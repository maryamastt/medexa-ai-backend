/** WP-31 — durable clinical→revenue pipeline handoff statuses. */
export const RcmPipelineHandoffStatus = {
  PENDING: 'PENDING',
  DISPATCHED: 'DISPATCHED',
  DISPATCH_FAILED: 'DISPATCH_FAILED',
  BLOCKED_DOCUMENTATION: 'BLOCKED_DOCUMENTATION',
} as const;

export type RcmPipelineHandoffStatusValue =
  (typeof RcmPipelineHandoffStatus)[keyof typeof RcmPipelineHandoffStatus];

/** EventBridge DetailType and domain event name. */
export const WP31_DOMAIN_EVENT = 'case.ready_for_rcm' as const;

export const WP31_EVENT_SCHEMA_VERSION = '1' as const;

export const WP31_AUDIT_ACTION = {
  HANDOFF_CREATED: 'RCM_PIPELINE_HANDOFF_CREATED',
  DISPATCHED: 'RCM_PIPELINE_DISPATCHED',
  DISPATCH_FAILED: 'RCM_PIPELINE_DISPATCH_FAILED',
  BLOCKED_DOCUMENTATION: 'RCM_PIPELINE_BLOCKED_DOCUMENTATION',
} as const;

export function wp31IdempotencyKey(tenantId: string, caseId: string): string {
  return `WP31:${tenantId}:${caseId}`;
}
