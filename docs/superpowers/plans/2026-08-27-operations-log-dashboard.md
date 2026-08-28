# Operations Log Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current two-panel operations page with a protected dashboard for live metrics, API access logs, agent runs, user activity, login activity, and safe environment details.

**Architecture:** Keep all implementation under `src/modules/ops`. Split CloudWatch metrics, API Gateway log parsing, and Prisma activity queries into focused services. Serve one dependency-free dashboard shell from `/ops`, with each view loading a dedicated Basic-Auth-protected JSON endpoint.

**Tech Stack:** NestJS, Prisma, AWS CloudWatch/CloudWatch Logs SDK, API Gateway HTTP API access logs, inline HTML/CSS/JavaScript.

## Global Constraints

- Never expose PHI, credentials, authorization headers, tokens, raw payloads, or database URLs.
- Keep the existing Basic Auth guard on every operations endpoint.
- Cap query windows, search length, row limits, and pagination cursors.
- Escape all UI-rendered values.
- Do not run the full backend build during this implementation.

---

### Task 1: Shared query contract and API log service

**Files:**
- Create: `src/modules/ops/dto/ops-list-query.dto.ts`
- Create: `src/modules/ops/ops.types.ts`
- Create: `src/modules/ops/services/ops-api-logs.service.ts`
- Create: `src/modules/ops/services/ops-api-logs.service.spec.ts`

- [ ] Define validated time-window, search, status, limit, and cursor query parameters.
- [ ] Parse structured API Gateway JSON events into an allowlisted response type.
- [ ] Sanitize malformed/free-text values, filter by status/search, and return bounded cursor pagination.
- [ ] Cover parsing, sanitization, filtering, and cursor behavior with focused tests.

### Task 2: Metrics and structured activity services

**Files:**
- Create: `src/modules/ops/services/ops-metrics.service.ts`
- Create: `src/modules/ops/services/ops-activity.service.ts`
- Create: `src/modules/ops/services/ops-activity.service.spec.ts`
- Modify: `src/modules/ops/ops.service.ts`

- [ ] Move the existing CloudWatch summary logic into `OpsMetricsService`.
- [ ] Query `AgentRun`, `AuditEvent`, and `LoginAudit` through Prisma with bounded filters and cursor pagination.
- [ ] Mask emails and sanitize all error/detail/user-agent text.
- [ ] Keep `OpsService` as a compatibility wrapper for existing summary/log tests while routes migrate.

### Task 3: Controller and module routes

**Files:**
- Modify: `src/modules/ops/ops.controller.ts`
- Modify: `src/modules/ops/ops.module.ts`
- Create: `src/modules/ops/ops.controller.spec.ts`

- [ ] Add `/live`, `/api-logs`, `/agents`, `/user-activity`, `/login-activity`, and `/environment`.
- [ ] Delegate each endpoint to its focused service and expose only allowlisted environment details.
- [ ] Register Prisma and service dependencies without weakening Basic Auth.
- [ ] Test route delegation and safe environment output.

### Task 4: API Gateway access-log infrastructure

**Files:**
- Modify: `infra/lib/medexa-dev-stack.ts`

- [ ] Expand access-log JSON with method, path, source IP, protocol, user agent, response length, integration status/error, and latency.
- [ ] Grant ECS read-only access to the API Gateway access log group and inject its name.
- [ ] Publish all new GET operations routes through API Gateway.

### Task 5: Sidebar dashboard

**Files:**
- Move/replace: `src/modules/ops/ops-dashboard.ts`
- Create: `src/modules/ops/dashboard/ops-dashboard.ts`
- Create: `src/modules/ops/dashboard/ops-dashboard.spec.ts`

- [ ] Implement responsive sidebar navigation for all six views.
- [ ] Add shared filters, refresh controls, loading/empty/error states, tables, cursor pagination, and a safe detail drawer.
- [ ] Keep near-live refresh limited to Live Monitoring and API General Logs.
- [ ] Verify navigation identifiers and safe rendering helpers with focused tests.

### Task 6: Focused verification

- [ ] Run only the operations-focused Jest suites.
- [ ] Run lint diagnostics on changed files.
- [ ] Review the final diff for secrets, PHI exposure, and unrelated changes.
- [ ] Do not run `npm run build` or deploy.
