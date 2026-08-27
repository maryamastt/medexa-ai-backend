# Operations Log Dashboard Design

## Goal

Replace the current single-page operations view with a structured admin monitoring dashboard inspired by the supplied reference. The dashboard will present live infrastructure health, API traffic, agent executions, user activity, login activity, and safe environment details without exposing PHI, credentials, tokens, or raw request payloads.

## Information Architecture

The fixed left sidebar will contain:

1. **Live Monitoring** — service health, CloudWatch metrics, request/error counters, and a near-live error stream.
2. **API General Logs** — API Gateway access events with time, route, method, status, source IP, trace/request ID, and latency.
3. **My Agents** — `AgentRun` and related invocation information: agent, status, model provider, duration, token counts, and sanitized error.
4. **User Activity** — structured `AuditEvent` records with actor, action, resource/case reference, and time.
5. **Login Activity** — structured `LoginAudit` records with event, masked email, IP, user agent, failure reason, and time.
6. **Environment Details** — non-secret deployment details such as environment, region, ECS service health, database mode, and release identifier.

All list pages will share time-window, search, status, row-limit, refresh, and cursor-pagination controls. Live refresh will be enabled only where it adds value.

## Backend Architecture

Keep operations code isolated inside `src/modules/ops`:

```text
src/modules/ops/
  dashboard/
    ops-dashboard.ts
  dto/
    ops-list-query.dto.ts
  services/
    ops-metrics.service.ts
    ops-api-logs.service.ts
    ops-activity.service.ts
  ops-auth.guard.ts
  ops.controller.ts
  ops.module.ts
  ops.types.ts
```

The controller will expose:

- `GET /ops` — dashboard HTML shell
- `GET /api/v1/ops/live`
- `GET /api/v1/ops/api-logs`
- `GET /api/v1/ops/agents`
- `GET /api/v1/ops/user-activity`
- `GET /api/v1/ops/login-activity`
- `GET /api/v1/ops/environment`

`OpsMetricsService` reads CloudWatch metrics. `OpsApiLogsService` reads and normalizes API Gateway access logs and selected sanitized application errors. `OpsActivityService` reads structured Prisma records for agents, audits, and login activity. The existing Basic Auth guard protects every operations route.

## Infrastructure Changes

Expand the API Gateway JSON access-log format with method, path, source IP, protocol, user agent, request ID, status, response length, integration status/error, and latency. Add the new operations routes to API Gateway. Existing least-privilege CloudWatch Logs permissions remain scoped to the Medexa log groups.

## UI Behaviour

The dashboard will use a responsive light admin layout matching the reference rather than copying it exactly. Navigation will switch views without a full page reload. Tables will have sticky headers, status badges, loading skeletons, clear empty states, pagination, and a sanitized row-detail drawer. A failed data source affects only its current panel and offers Retry.

## Security and Privacy

- Never return secrets, authorization headers, database URLs, tokens, raw request/response bodies, or decrypted PHI.
- Mask email addresses and sanitize all CloudWatch/database text before returning it.
- Validate and cap time windows, search length, and row limits.
- Escape all values rendered into HTML.
- Preserve Basic Auth and tenant-middleware bypass only for the separately protected operations routes.
- Environment details use an explicit allowlist.

## Testing

- Unit tests for API Gateway log parsing, filtering, pagination, masking, and sanitization.
- Unit tests for agent, audit, and login record mapping.
- Controller tests for query validation and route/service delegation.
- Guard tests confirming missing or invalid Basic Auth is rejected.
- Dashboard tests for safe interpolation and expected navigation/view identifiers.
- Full backend test and build verification before deployment.

## Acceptance Criteria

- Each sidebar item loads distinct real data from its documented source.
- Live Monitoring refreshes without reloading the page.
- Filters and cursor pagination work consistently.
- Empty/error states are understandable and isolated.
- No sensitive payload or credential material is exposed.
- Existing health, API, and deployment behaviour remains intact.
