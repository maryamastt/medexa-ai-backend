import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { type OpsListQuery } from '../ops.types';
import { classifyClient, maskIp } from './ops-api-logs.service';

const MAX_WINDOW_MINUTES = 129_600;
const MAX_LIMIT = 200;
const MAX_SEARCH_LENGTH = 120;
const MAX_ACTIVITY_STATUS_LENGTH = 32;
const MAX_CURSOR_LENGTH = 2048;
const MAX_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
const UNKNOWN = 'Other/Unknown';
const CURSOR_VERSION = 1;

type CursorKind = 'agents' | 'audits' | 'logins';
type CursorValue = {
  kind: CursorKind;
  timestamp: Date;
  id: string;
};

type AgentRow = {
  id: string;
  caseId: string | null;
  visitId: string | null;
  agent: string;
  status: string;
  modelProvider: string;
  startedAt: Date | null;
  completedAt: Date | null;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string;
  createdAt: Date;
};

type AuditRow = {
  id: string;
  caseId: string | null;
  actor: string;
  action: string;
  reasonCategory: string | null;
  occurredAt: Date;
};

type LoginRow = {
  id: string;
  event: string;
  emailAttempted: string;
  ip: string | null;
  userAgent: string | null;
  reason: string | null;
  occurredAt: Date;
};

const AGENT_CLASSIFICATIONS = new Map<string, string>([
  ['ambient_scribe', 'ambient_scribe'],
  ['eligibility', 'eligibility'],
  ['preauth', 'preauth'],
  ['claims', 'claims'],
  ['claim_submission', 'claim_submission'],
  ['coding', 'coding'],
  ['denials', 'denials'],
  ['appeals', 'appeals'],
  ['reconciliation', 'reconciliation'],
]);

const AGENT_STATUS_CLASSIFICATIONS = new Map<string, string>([
  ['pending', 'Pending'],
  ['queued', 'Queued'],
  ['running', 'Running'],
  ['completed', 'Completed'],
  ['succeeded', 'Succeeded'],
  ['failed', 'Failed'],
  ['cancelled', 'Cancelled'],
  ['skipped', 'Skipped'],
]);

const MODEL_PROVIDER_CLASSIFICATIONS = new Map<string, string>([
  ['aws-bedrock', 'aws-bedrock'],
  ['bedrock', 'aws-bedrock'],
  ['anthropic', 'anthropic'],
  ['openai', 'openai'],
  ['azure-openai', 'azure-openai'],
  ['mock', 'mock'],
]);

const AUDIT_ACTION_CLASSIFICATIONS = new Map<string, string>([
  ['agent_decision', 'Agent Decision'],
  ['approve', 'Approve'],
  ['override', 'Override'],
  ['escalate', 'Escalate'],
  ['divergence_resolution', 'Divergence Resolution'],
  ['user_created', 'User Created'],
  ['user_deactivated', 'User Deactivated'],
  ['login', 'Login'],
  ['payment_posted', 'Payment Posted'],
  ['variance_flagged', 'Variance Flagged'],
  ['variance_resolved', 'Variance Resolved'],
  ['resubmission', 'Resubmission'],
  ['rule_created', 'Rule Created'],
  ['rule_updated', 'Rule Updated'],
  ['rule_deleted', 'Rule Deleted'],
  ['claim_assembled', 'Claim Assembled'],
  ['claim_acknowledged', 'Claim Acknowledged'],
  ['claim_rejected', 'Claim Rejected'],
  ['claim_signed', 'Claim Signed'],
  ['claim_submitted', 'Claim Submitted'],
  ['claim_scrub_blocked', 'Claim Scrub Blocked'],
  ['claim_scrub_passed', 'Claim Scrub Passed'],
  ['claim_rejection_escalated', 'Claim Rejection Escalated'],
  ['case_reviewed', 'Case Reviewed'],
]);

const AUDIT_CATEGORY_CLASSIFICATIONS = new Map<string, string>([
  ['agent-gap', 'Agent gap'],
  ['new-payer-rule', 'New payer rule'],
  ['provider-workflow-issue', 'Provider workflow issue'],
  ['coding-data-issue', 'Coding / data issue'],
  ['missing-document-issue', 'Missing document issue'],
  ['human-reviewer-correction', 'Human reviewer correction'],
  ['payer-clearinghouse-ambiguity', 'Payer / clearinghouse ambiguity'],
  ['no-action-required', 'No action required'],
]);

const LOGIN_EVENT_CLASSIFICATIONS = new Map<string, string>([
  ['login', 'Login'],
  ['login_succeeded', 'Login succeeded'],
  ['login_success', 'Login succeeded'],
  ['login_failed', 'Login failed'],
  ['logout', 'Logout'],
  ['password_reset_requested', 'Password reset requested'],
  ['password_reset_completed', 'Password reset completed'],
  ['mfa_challenge', 'MFA challenge'],
  ['account_locked', 'Account locked'],
]);

@Injectable()
export class OpsActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async listAgents(query: OpsListQuery) {
    const key = hmacKey(this.config);
    const normalized = normalizeQuery(query, 'agents', key);
    try {
      const rows = await this.prisma.raw.agentRun.findMany({
        where: {
          AND: [
            { createdAt: { gte: normalized.since } },
            ...(normalized.cursor
              ? [createdAtCursorWhere(normalized.cursor)]
              : []),
            ...(normalized.activityStatus
              ? [
                  {
                    status: activityStatusFilter(normalized.activityStatus),
                  },
                ]
              : []),
            ...(normalized.search
              ? [
                  {
                    OR: [
                      {
                        agent: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        status: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        modelProvider: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: normalized.limit + 1,
        select: {
          id: true,
          caseId: true,
          visitId: true,
          agent: true,
          status: true,
          modelProvider: true,
          startedAt: true,
          completedAt: true,
          inputTokens: true,
          outputTokens: true,
          errorMessage: true,
          createdAt: true,
        },
      });

      return pageResult(
        rows as AgentRow[],
        normalized,
        key,
        (row) => row.createdAt,
        (row) => mapAgent(row, key),
      );
    } catch {
      throw unavailable();
    }
  }

  async listAuditEvents(query: OpsListQuery) {
    const key = hmacKey(this.config);
    const normalized = normalizeQuery(query, 'audits', key);
    try {
      const rows = await this.prisma.raw.auditEvent.findMany({
        where: {
          AND: [
            { occurredAt: { gte: normalized.since } },
            ...(normalized.cursor
              ? [occurredAtCursorWhere(normalized.cursor)]
              : []),
            ...(normalized.activityStatus
              ? [
                  {
                    action: activityStatusFilter(normalized.activityStatus),
                  },
                ]
              : []),
            ...(normalized.search
              ? [
                  {
                    OR: [
                      {
                        actor: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        action: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        reasonCategory: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: normalized.limit + 1,
        select: {
          id: true,
          caseId: true,
          actor: true,
          action: true,
          reasonCategory: true,
          occurredAt: true,
        },
      });

      return pageResult(
        rows as AuditRow[],
        normalized,
        key,
        (row) => row.occurredAt,
        (row) => mapAudit(row, key),
      );
    } catch {
      throw unavailable();
    }
  }

  async listLoginActivity(query: OpsListQuery) {
    const key = hmacKey(this.config);
    const normalized = normalizeQuery(query, 'logins', key);
    try {
      const rows = await this.prisma.raw.loginAudit.findMany({
        where: {
          AND: [
            { occurredAt: { gte: normalized.since } },
            ...(normalized.cursor
              ? [occurredAtCursorWhere(normalized.cursor)]
              : []),
            ...(normalized.activityStatus
              ? [
                  {
                    event: activityStatusFilter(normalized.activityStatus),
                  },
                ]
              : []),
            ...(normalized.search
              ? [
                  {
                    OR: [
                      {
                        event: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                      {
                        emailAttempted: {
                          contains: normalized.search,
                          mode: 'insensitive' as const,
                        },
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: normalized.limit + 1,
        select: {
          id: true,
          event: true,
          emailAttempted: true,
          ip: true,
          userAgent: true,
          reason: true,
          occurredAt: true,
        },
      });

      return pageResult(
        rows as LoginRow[],
        normalized,
        key,
        (row) => row.occurredAt,
        mapLogin,
      );
    } catch {
      throw unavailable();
    }
  }
}

function normalizeQuery(
  query: OpsListQuery,
  kind: CursorKind,
  key: Buffer,
) {
  const windowMinutes = boundedInteger(
    query.windowMinutes,
    1,
    MAX_WINDOW_MINUTES,
    15,
  );
  const limit = boundedInteger(query.limit, 1, MAX_LIMIT, 100);
  const search = normalizeBoundedText(query.search, MAX_SEARCH_LENGTH);
  const activityStatus = normalizeActivityStatus(query.activityStatus, kind);
  const cursor =
    query.cursor === undefined
      ? undefined
      : verifyCursor(query.cursor, kind, key);
  return {
    kind,
    windowMinutes,
    limit,
    search,
    activityStatus,
    cursor,
    since: new Date(Date.now() - windowMinutes * 60_000),
  };
}

function normalizeActivityStatus(
  value: string | undefined,
  kind: CursorKind,
): string | string[] | undefined {
  const normalized = normalizeBoundedText(value, MAX_ACTIVITY_STATUS_LENGTH);
  if (normalized === undefined) return undefined;
  const key = normalizeClassificationKey(normalized);
  const classifications =
    kind === 'agents'
      ? AGENT_STATUS_CLASSIFICATIONS
      : kind === 'audits'
        ? AUDIT_ACTION_CLASSIFICATIONS
        : LOGIN_EVENT_CLASSIFICATIONS;
  const display = classifications.get(key);
  if (!display) throw invalidRequest();
  if (kind === 'agents') return display;
  const persistedValues = [...classifications.entries()]
    .filter(([, candidateDisplay]) => candidateDisplay === display)
    .map(([candidateKey]) => candidateKey.toLocaleUpperCase());
  return persistedValues.length === 1 ? persistedValues[0] : persistedValues;
}

function activityStatusFilter(value: string | string[]) {
  return Array.isArray(value)
    ? { in: value, mode: 'insensitive' as const }
    : { equals: value, mode: 'insensitive' as const };
}

function normalizeBoundedText(
  value: string | undefined,
  maxLength: number,
): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
  return normalized || undefined;
}

function createdAtCursorWhere(cursor: CursorValue) {
  return {
    OR: [
      { createdAt: { lt: cursor.timestamp } },
      { createdAt: cursor.timestamp, id: { lt: cursor.id } },
    ],
  };
}

function occurredAtCursorWhere(cursor: CursorValue) {
  return {
    OR: [
      { occurredAt: { lt: cursor.timestamp } },
      { occurredAt: cursor.timestamp, id: { lt: cursor.id } },
    ],
  };
}

function pageResult<Row extends { id: string }, Item>(
  rows: Row[],
  query: {
    kind: CursorKind;
    windowMinutes: number;
    limit: number;
  },
  key: Buffer,
  timestampOf: (row: Row) => Date,
  map: (row: Row) => Item,
) {
  const hasMore = rows.length > query.limit;
  const visibleRows = rows.slice(0, query.limit);
  const last = hasMore ? visibleRows.at(-1) : undefined;
  return {
    generatedAt: new Date().toISOString(),
    windowMinutes: query.windowMinutes,
    items: visibleRows.map(map),
    ...(last
      ? {
          nextCursor: signCursor(
            {
              kind: query.kind,
              timestamp: timestampOf(last),
              id: last.id,
            },
            key,
          ),
        }
      : {}),
  };
}

function mapAgent(row: AgentRow, key: Buffer) {
  return {
    agent: classifyFixed(row.agent, AGENT_CLASSIFICATIONS),
    status: classifyFixed(row.status, AGENT_STATUS_CLASSIFICATIONS),
    modelProvider: classifyFixed(
      row.modelProvider,
      MODEL_PROVIDER_CLASSIFICATIONS,
    ),
    durationMs: durationMs(row.startedAt, row.completedAt),
    inputTokens: nonNegativeInteger(row.inputTokens),
    outputTokens: nonNegativeInteger(row.outputTokens),
    error: classifyOperationalError(row.errorMessage),
    reference: row.caseId
      ? pseudonymousReference('case', row.caseId, key)
      : row.visitId
        ? pseudonymousReference('visit', row.visitId, key)
        : null,
    startedAt: isoDate(row.startedAt),
    completedAt: isoDate(row.completedAt),
    createdAt: isoDate(row.createdAt),
  };
}

function mapAudit(row: AuditRow, key: Buffer) {
  return {
    actor: classifyActor(row.actor),
    action: classifyFixed(row.action, AUDIT_ACTION_CLASSIFICATIONS),
    resource: row.caseId
      ? pseudonymousReference('case', row.caseId, key)
      : null,
    category: row.reasonCategory
      ? classifyFixed(row.reasonCategory, AUDIT_CATEGORY_CLASSIFICATIONS)
      : null,
    timestamp: isoDate(row.occurredAt),
  };
}

function mapLogin(row: LoginRow) {
  return {
    event: classifyFixed(row.event, LOGIN_EVENT_CLASSIFICATIONS),
    email: maskEmail(row.emailAttempted),
    ip: maskIp(row.ip ?? undefined),
    userAgent: classifyClient(row.userAgent ?? undefined),
    failureReason: classifyLoginFailure(row.reason),
    timestamp: isoDate(row.occurredAt),
  };
}

function classifyFixed(value: string, values: Map<string, string>): string {
  return values.get(normalizeClassificationKey(value)) ?? UNKNOWN;
}

function normalizeClassificationKey(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, '_');
}

function classifyActor(value: string): string {
  const normalized = value.trim().toLocaleLowerCase();
  if (/^system(?::[a-z0-9_-]+)?$/.test(normalized)) {
    return normalized.includes('agent') ? 'Agent' : 'System';
  }
  if (/^(?:agent|automation)$/.test(normalized)) return 'Agent';
  if (/^(?:reviewer|clinician)$/.test(normalized)) return 'Reviewer';
  if (/^(?:admin|administrator)$/.test(normalized)) return 'Administrator';
  if (/^(?:service|api|integration)$/.test(normalized)) return 'Service';
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      normalized,
    ) ||
    /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}$/i.test(normalized)
  ) {
    return 'User';
  }
  return UNKNOWN;
}

function pseudonymousReference(
  type: 'case' | 'visit',
  id: string,
  key: Buffer,
) {
  const value = createHmac('sha256', key)
    .update(`ops:${type}:${id}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
  return { type, value: `${type}_${value}` };
}

function maskEmail(value: string): string | null {
  const match = value
    .trim()
    .match(
      /^([A-Z0-9._%+-])[A-Z0-9._%+-]*@([A-Z0-9-])[A-Z0-9-]*(\.[A-Z]{2,63})$/i,
    );
  return match ? `${match[1]}***@${match[2]}***${match[3]}` : null;
}

function classifyOperationalError(value: string): string | null {
  const error = value.trim();
  if (!error || /^(?:-|none|null)$/i.test(error)) return null;
  if (/\b(?:timed?\s*out|timeout|deadline exceeded)\b/i.test(error)) {
    return 'Timeout';
  }
  if (/\b(?:throttl|rate.?limit|too many requests|quota)\w*/i.test(error)) {
    return 'Throttled';
  }
  if (/\b(?:authoriz|forbidden|access denied|permission)\w*/i.test(error)) {
    return 'Authorization';
  }
  if (/\b(?:authenticat|invalid credentials?|invalid signature)\w*/i.test(error)) {
    return 'Authentication';
  }
  if (/\b(?:econn\w*|connection|network|dns|socket|refused|reset)\b/i.test(error)) {
    return 'Connection';
  }
  if (/\b(?:bad gateway|unavailable|service down|not reachable)\b/i.test(error)) {
    return 'Unavailable';
  }
  return UNKNOWN;
}

function classifyLoginFailure(value: string | null): string | null {
  if (value === null || !value.trim() || /^(?:-|none|null)$/i.test(value.trim())) {
    return null;
  }
  if (
    /\b(?:invalid|incorrect|wrong|bad|expired)\b.*\b(?:password|credentials?|code)\b/i.test(
      value,
    )
  ) {
    return 'InvalidCredentials';
  }
  if (/\b(?:locked|lockout|too many attempts)\b/i.test(value)) {
    return 'LockedOut';
  }
  if (/\b(?:disabled|inactive|suspended)\b/i.test(value)) return 'Disabled';
  if (/\b(?:mfa|multi.?factor|one.?time|otp)\b/i.test(value)) return 'MFA';
  if (/\b(?:throttl|rate.?limit|quota)\w*/i.test(value)) return 'RateLimited';
  if (/\b(?:unauthoriz|forbidden|access denied|permission)\w*/i.test(value)) {
    return 'Unauthorized';
  }
  return UNKNOWN;
}

function durationMs(startedAt: Date | null, completedAt: Date | null) {
  if (!startedAt || !completedAt) return null;
  const duration = completedAt.getTime() - startedAt.getTime();
  if (!Number.isFinite(duration)) return null;
  return Math.min(MAX_DURATION_MS, Math.max(0, Math.trunc(duration)));
}

function nonNegativeInteger(value: number): number {
  return Number.isSafeInteger(value) ? Math.max(0, value) : 0;
}

function isoDate(value: Date | null): string | null {
  if (!value || Number.isNaN(value.getTime())) return null;
  return value.toISOString();
}

function hmacKey(config: ConfigService): Buffer {
  const encoded =
    config.get<string>('PHI_HMAC_KEY') ?? process.env.PHI_HMAC_KEY;
  if (!encoded || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw invalidRequest();
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) {
    throw invalidRequest();
  }
  return key;
}

function signCursor(cursor: CursorValue, key: Buffer): string {
  const payload = Buffer.from(
    JSON.stringify({
      v: CURSOR_VERSION,
      k: cursor.kind,
      t: cursor.timestamp.toISOString(),
      i: cursor.id,
    }),
    'utf8',
  ).toString('base64url');
  const signature = createHmac('sha256', key)
    .update(cursorSignatureInput(payload), 'utf8')
    .digest('base64url');
  return `${payload}.${signature}`;
}

function verifyCursor(
  value: string,
  expectedKind: CursorKind,
  key: Buffer,
): CursorValue {
  if (
    value.length === 0 ||
    value.length > MAX_CURSOR_LENGTH ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw invalidRequest();
  }
  try {
    const [payload, encodedSignature] = value.split('.');
    const payloadBytes = Buffer.from(payload, 'base64url');
    const signature = Buffer.from(encodedSignature, 'base64url');
    if (
      payloadBytes.toString('base64url') !== payload ||
      signature.toString('base64url') !== encodedSignature
    ) {
      throw invalidRequest();
    }
    const expectedSignature = createHmac('sha256', key)
      .update(cursorSignatureInput(payload), 'utf8')
      .digest();
    if (
      signature.length !== expectedSignature.length ||
      !timingSafeEqual(signature, expectedSignature)
    ) {
      throw invalidRequest();
    }
    const parsed = JSON.parse(payloadBytes.toString('utf8')) as {
      v?: unknown;
      k?: unknown;
      t?: unknown;
      i?: unknown;
    };
    const timestamp =
      typeof parsed.t === 'string' ? new Date(parsed.t) : new Date(Number.NaN);
    if (
      parsed.v !== CURSOR_VERSION ||
      parsed.k !== expectedKind ||
      Number.isNaN(timestamp.getTime()) ||
      timestamp.toISOString() !== parsed.t ||
      typeof parsed.i !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        parsed.i,
      )
    ) {
      throw invalidRequest();
    }
    return { kind: expectedKind, timestamp, id: parsed.i };
  } catch {
    throw invalidRequest();
  }
}

function cursorSignatureInput(payload: string): string {
  return `medexa:ops:cursor:${payload}`;
}

function invalidRequest() {
  return new BadRequestException('Invalid operations request');
}

function unavailable() {
  return new ServiceUnavailableException(
    'Operations activity data is unavailable',
  );
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  return Number.isInteger(value) && value >= minimum && value <= maximum
    ? value
    : fallback;
}
