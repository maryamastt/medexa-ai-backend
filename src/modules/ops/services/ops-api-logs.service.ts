import { Inject, Injectable } from '@nestjs/common';
import {
  FilterLogEventsCommand,
  type CloudWatchLogsClient,
  type FilteredLogEvent,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  CLOUDWATCH_LOGS_CLIENT,
} from '../ops.service';
import {
  type OpsApiLogEvent,
  type OpsApiLogPage,
  type OpsClientFamily,
  type OpsIntegrationErrorCategory,
  type OpsListQuery,
} from '../ops.types';

const DEFAULT_LOG_GROUP = '/medexa/dev/api-gateway';
const MAX_CURSOR_LENGTH = 2048;
const MAX_WINDOW_MINUTES = 129_600;
/** Scan enough CloudWatch pages so newest events are in the buffer (CW returns oldest-first). */
const MAX_CLOUDWATCH_PAGES = 20;
const MAX_EVENTS_COLLECT = 1000;
const CLOUDWATCH_PAGE_SIZE = 100;
const ALLOWED_HTTP_METHODS = new Set([
  'CONNECT',
  'DELETE',
  'GET',
  'HEAD',
  'OPTIONS',
  'PATCH',
  'POST',
  'PUT',
  'TRACE',
]);
const SAFE_ROUTE_STATIC_SEGMENTS = new Set([
  'agents',
  'api',
  'api-logs',
  'benefits',
  'bypass',
  'cases',
  'claims',
  'coverages',
  'eligibility',
  'environment',
  'facilities',
  'health',
  'history',
  'live',
  'login-activity',
  'logs',
  'lookup',
  'ops',
  'patients',
  'ready',
  'reconcile',
  'reconciliation',
  'remittances',
  'denials',
  'preauth',
  'submission',
  'claim-submission',
  'resolve',
  'reviewer-inbox',
  'status',
  'summary',
  'user-activity',
  'visits',
]);

type StructuredAccessLog = Record<string, unknown>;

@Injectable()
export class OpsApiLogsService {
  constructor(
    @Inject(CLOUDWATCH_LOGS_CLIENT)
    private readonly logs: CloudWatchLogsClient,
  ) {}

  async list(query: OpsListQuery): Promise<OpsApiLogPage> {
    const windowMinutes = boundedInteger(
      query.windowMinutes,
      1,
      MAX_WINDOW_MINUTES,
      120,
    );
    const limit = boundedInteger(query.limit, 1, 200, 100);
    const search = sanitizeText(query.search, 120)?.toLocaleLowerCase();
    const status =
      query.status !== undefined
        ? boundedInteger(query.status, 100, 599, -1)
        : undefined;
    const minStatus =
      query.minStatus !== undefined
        ? boundedInteger(query.minStatus, 100, 599, -1)
        : undefined;
    const startTime = Date.now() - windowMinutes * 60_000;
    const logGroupName =
      process.env.OPS_API_ACCESS_LOG_GROUP ?? DEFAULT_LOG_GROUP;
    const filterPattern =
      status !== undefined && status !== -1
        ? `{ $.status = ${status} }`
        : minStatus !== undefined && minStatus !== -1
          ? `{ $.status >= ${minStatus} }`
          : undefined;

    const offset = parseOffsetCursor(query.cursor);
    const collected: OpsApiLogEvent[] = [];
    let cwToken: string | undefined;

    for (let page = 0; page < MAX_CLOUDWATCH_PAGES; page += 1) {
      const response = await this.logs.send(
        new FilterLogEventsCommand({
          logGroupName,
          startTime,
          limit: CLOUDWATCH_PAGE_SIZE,
          interleaved: true,
          nextToken: cwToken,
          ...(filterPattern ? { filterPattern } : {}),
        }),
      );

      const rawEvents = response.events ?? [];
      const pageEvents = rawEvents
        .map(normalizeEvent)
        .filter((event): event is OpsApiLogEvent => event !== null)
        .filter((event) => !isNoiseApiEvent(event))
        .filter((event) => status === undefined || event.status === status)
        .filter(
          (event) =>
            minStatus === undefined ||
            (event.status !== null && event.status >= minStatus),
        )
        .filter((event) => !search || matchesSearch(event, search));

      collected.push(...pageEvents);

      const token =
        typeof response.nextToken === 'string' &&
        response.nextToken.length > 0 &&
        response.nextToken.length <= MAX_CURSOR_LENGTH
          ? response.nextToken
          : undefined;

      if (!token || rawEvents.length === 0) {
        break;
      }
      if (collected.length >= MAX_EVENTS_COLLECT) {
        break;
      }
      cwToken = token;
    }

    // CloudWatch returns oldest-first; Ops UI should show newest first.
    collected.sort((a, b) => {
      const aMs = a.timestamp ? Date.parse(a.timestamp) : 0;
      const bMs = b.timestamp ? Date.parse(b.timestamp) : 0;
      return bMs - aMs;
    });
    const pageEvents = collected.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextCursor =
      nextOffset < collected.length ? String(nextOffset) : undefined;

    return {
      generatedAt: new Date().toISOString(),
      windowMinutes,
      events: pageEvents,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }
}

/** Only drop pure CORS/probe noise — health, ops, and business routes stay visible. */
function isNoiseApiEvent(event: OpsApiLogEvent): boolean {
  const method = event.method?.toUpperCase();
  return method === 'OPTIONS' || method === 'HEAD';
}

function parseOffsetCursor(cursor: string | undefined): number {
  if (
    typeof cursor !== 'string' ||
    cursor.length === 0 ||
    cursor.length > MAX_CURSOR_LENGTH
  ) {
    return 0;
  }
  const offset = Number(cursor);
  if (!Number.isInteger(offset) || offset < 0) return 0;
  return offset;
}

function normalizeEvent(event: FilteredLogEvent): OpsApiLogEvent | null {
  const structured = parseStructuredEvent(event.message);
  if (!structured) return null;

  const routeKey = readString(structured, 'routeKey');
  const explicitMethod = readString(structured, 'method');
  const method =
    explicitMethod === undefined
      ? methodFromRouteKey(routeKey)
      : sanitizeMethod(explicitMethod);
  const route = normalizeRoute(
    routeKey,
    readString(structured, 'route', 'resourcePath'),
    readString(structured, 'path'),
  );

  return {
    timestamp: normalizeTimestamp(
      event.timestamp,
      readString(structured, 'timestamp', 'requestTime'),
    ),
    method,
    route,
    status: httpStatus(readNumber(structured, 'status')),
    sourceIp: maskIp(
      readString(structured, 'sourceIp', 'sourceIP', 'ip'),
    ),
    protocol: sanitizeProtocol(readString(structured, 'protocol')),
    userAgent: classifyClient(readString(structured, 'userAgent')),
    requestId: normalizeRequestId(readString(structured, 'requestId')),
    responseLength: nonNegativeNumber(
      readNumber(structured, 'responseLength'),
    ),
    integrationStatus: httpStatus(
      readNumber(structured, 'integrationStatus'),
    ),
    integrationError: classifyIntegrationError(
      readString(structured, 'integrationError'),
    ),
    latencyMs: nonNegativeNumber(
      readNumber(structured, 'responseLatency', 'latency', 'latencyMs'),
    ),
  };
}

function parseStructuredEvent(message: string | undefined): StructuredAccessLog | null {
  if (!message) return null;
  try {
    const parsed: unknown = JSON.parse(message);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as StructuredAccessLog)
      : null;
  } catch {
    return null;
  }
}

function readString(
  event: StructuredAccessLog,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = event[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function readNumber(
  event: StructuredAccessLog,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const value = event[key];
    if (
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))
    ) {
      return Number(value);
    }
  }
  return undefined;
}

function sanitizeText(
  value: string | undefined,
  maxLength: number,
): string | null {
  if (value === undefined) return null;
  const sanitized = redactSensitiveSegments(
    value.replace(/[\u0000-\u001f\u007f]+/g, ' '),
  )
    .replace(
      /\b([A-Z0-9._%+-])[A-Z0-9._%+-]*@([A-Z0-9-])[A-Z0-9-]*(\.[A-Z]{2,63})\b/gi,
      '$1***@$2***$3',
    )
    .replace(
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s,;}]+/gi,
      '[REDACTED_URL]',
    )
    .replace(
      /\b(patient|member|claim|case|encounter|visit|medical[-_ ]?record|health[-_ ]?record|mrn|emirates|national|insurance|policy|subscriber|beneficiary|medicare|medicaid|nhs|ssn)(?:[-_ ]?(?:id|number|no))?\b(?:\s*(?:[:=#]|\bis\b)\s*|\s+)["']?[A-Za-z0-9][A-Za-z0-9._-]*["']?/gi,
      '$1=[REDACTED_HEALTH_ID]',
    )
    .replace(
      /\b(?:sk|pk|api)[_-][A-Za-z0-9_-]{8,}\b/gi,
      '[REDACTED]',
    )
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
      '[REDACTED_IDENTIFIER]',
    )
    .replace(/\b\d{6,}\b/g, '[REDACTED_IDENTIFIER]')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
  return sanitized || null;
}

function redactSensitiveSegments(value: string): string {
  const cookieLabel = '(?:cookie|set-cookie)';
  const credentialLabel =
    '(?:authorization|password|passwd|secret|(?:access|refresh|id)[_-]?token|token|api[-_ ]?key|x-api-key|session(?:id)?|database[_-]?url|private[_-]?key|phi(?:[_-](?:encryption|hmac))?[_-]?key)';
  const quotedOrTail = `(?:"[^"]*"|'[^']*'|[^,;\\n}]*)`;
  const quotedOrCookieTail = `(?:"[^"]*"|'[^']*'|[^,\\n}]*)`;

  return value
    .replace(
      new RegExp(`\\b(${cookieLabel})\\b\\s*[:=]\\s*${quotedOrCookieTail}`, 'gi'),
      '$1=[REDACTED]',
    )
    .replace(
      new RegExp(`\\b(${credentialLabel})\\b\\s*[:=]\\s*${quotedOrTail}`, 'gi'),
      '$1=[REDACTED]',
    )
    .replace(
      /\b(Bearer|Basic|ApiKey)\b\s+(?:"[^"]*"|'[^']*'|[^,;\n}]*)/gi,
      '$1 [REDACTED]',
    );
}

function sanitizeMethod(value: string | undefined): string | null {
  const method = sanitizeText(value, 16)?.toUpperCase();
  return method && ALLOWED_HTTP_METHODS.has(method) ? method : null;
}

function sanitizeProtocol(value: string | undefined): string | null {
  const protocol = sanitizeText(value, 16)?.toUpperCase();
  return protocol && /^HTTP\/(?:1(?:\.[01])?|2(?:\.0)?|3)$/.test(protocol)
    ? protocol
    : null;
}

export function classifyClient(value: string | undefined): OpsClientFamily | null {
  if (value === undefined) return null;
  if (/\b(?:edg|edge|edgios|edga)\//i.test(value)) return 'Edge';
  if (/\b(?:chrome|crios)\//i.test(value)) return 'Chrome';
  if (/\b(?:firefox|fxios)\//i.test(value)) return 'Firefox';
  if (/\bsafari\//i.test(value)) return 'Safari';
  if (/\bcurl\//i.test(value)) return 'curl';
  if (/\bpostman(?:runtime)?\//i.test(value)) return 'Postman';
  if (/\b(?:aws|amazon)(?:[-_/ ]|$)/i.test(value)) return 'AWS';
  return 'Other/Unknown';
}

function classifyIntegrationError(
  value: string | undefined,
): OpsIntegrationErrorCategory | null {
  if (value === undefined || !value.trim() || /^(?:-|none|null)$/i.test(value.trim())) {
    return null;
  }
  if (/\b(?:timed?\s*out|timeout|deadline exceeded)\b/i.test(value)) {
    return 'Timeout';
  }
  if (/\b(?:throttl|rate.?limit|too many requests|quota)\w*/i.test(value)) {
    return 'Throttled';
  }
  if (/\b(?:authoriz|forbidden|access denied|permission)\w*/i.test(value)) {
    return 'Authorization';
  }
  if (/\b(?:authenticat|invalid credentials?|invalid signature)\w*/i.test(value)) {
    return 'Authentication';
  }
  if (/\b(?:econn\w*|connection|network|dns|socket|refused|reset)\b/i.test(value)) {
    return 'Connection';
  }
  if (/\b(?:bad gateway|unavailable|service down|not reachable)\b/i.test(value)) {
    return 'Unavailable';
  }
  return 'Other/Unknown';
}

function normalizeRequestId(value: string | undefined): string | null {
  if (
    !value ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    return null;
  }
  return value.toLowerCase();
}

function isProxyCatchAllPath(path: string | undefined): boolean {
  if (!path) return false;
  const bare = path.split(/[?#]/, 1)[0];
  return bare === '/{proxy+}' || bare === '/{proxy}' || bare === '$default';
}

function normalizeRoute(
  routeKey: string | undefined,
  possibleTemplate: string | undefined,
  rawPath: string | undefined,
): string | null {
  const parsedRouteKey = parseRouteKey(routeKey);
  // HTTP API catch-all logs as ANY /{proxy+} — prefer the real request path.
  if (
    rawPath &&
    (isProxyCatchAllPath(parsedRouteKey?.path) ||
      isProxyCatchAllPath(possibleTemplate) ||
      !parsedRouteKey)
  ) {
    const fromPath = sanitizeRequestPath(rawPath);
    if (fromPath) return fromPath;
  }
  if (parsedRouteKey && !isProxyCatchAllPath(parsedRouteKey.path)) {
    return sanitizeRouteTemplate(parsedRouteKey.path);
  }
  if (possibleTemplate?.includes('{') && !isProxyCatchAllPath(possibleTemplate)) {
    return sanitizeRouteTemplate(possibleTemplate);
  }
  return sanitizeRequestPath(rawPath ?? possibleTemplate) ?? genericPathShape(rawPath);
}

function sanitizeRouteTemplate(value: string): string | null {
  const withoutQuery = value.split(/[?#]/, 1)[0];
  if (!withoutQuery.startsWith('/')) return null;
  if (withoutQuery === '/') return '/';
  const segments = withoutQuery.split('/').slice(1);
  if (segments.length > 20 || segments.some((segment) => !segment)) return null;
  const normalized = segments.map((segment) => {
    const placeholder = segment.match(/^\{[A-Za-z][A-Za-z0-9_]*\+?\}$/);
    if (placeholder) return '{param}';
    const sanitized = sanitizeText(segment, 64);
    return sanitized &&
      sanitized === segment &&
      /^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/.test(sanitized) &&
      (SAFE_ROUTE_STATIC_SEGMENTS.has(sanitized) ||
        /^v\d{1,2}$/.test(sanitized)) &&
      !isIdentifierLikeSegment(sanitized)
      ? sanitized
      : '{segment}';
  });
  return `/${normalized.join('/')}`.slice(0, 256);
}

/** Keep real API path literals; redact only id-like / PHI-looking segments. */
function sanitizeRequestPath(value: string | undefined): string | null {
  if (!value) return null;
  const withoutQuery = value.split(/[?#]/, 1)[0];
  if (!withoutQuery.startsWith('/')) return null;
  if (withoutQuery === '/') return '/';
  const segments = withoutQuery.split('/').slice(1).filter(Boolean);
  if (segments.length === 0 || segments.length > 20) return null;
  const normalized = segments.map((segment) => {
    if (/^\{[A-Za-z][A-Za-z0-9_]*\+?\}$/.test(segment)) return '{param}';
    if (isIdentifierLikeSegment(segment)) return '{id}';
    const sanitized = sanitizeText(segment, 64);
    if (!sanitized || sanitized !== segment) return '{segment}';
    // Stable Nest path tokens: api, v1, kebab-case resource names.
    if (/^v\d{1,2}$/.test(sanitized)) return sanitized;
    if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(sanitized)) return sanitized;
    return '{segment}';
  });
  return `/${normalized.join('/')}`.slice(0, 256);
}

function genericPathShape(value: string | undefined): string | null {
  if (!value) return null;
  const path = value.split(/[?#]/, 1)[0];
  if (!path.startsWith('/')) return null;
  if (path === '/') return '/';
  const segmentCount = path.split('/').slice(1).filter(Boolean).length;
  if (segmentCount === 0 || segmentCount > 20) return null;
  return `/${Array.from({ length: segmentCount }, () => '{segment}').join('/')}`;
}

function methodFromRouteKey(routeKey: string | undefined): string | null {
  return parseRouteKey(routeKey)?.method ?? null;
}

function parseRouteKey(
  routeKey: string | undefined,
): { method: string; path: string } | null {
  if (!routeKey || routeKey === '$default') return null;
  const match = routeKey.match(/^([A-Z]+) (\/[^\s?#]*)$/);
  return match && ALLOWED_HTTP_METHODS.has(match[1])
    ? { method: match[1], path: match[2] }
    : null;
}

function isIdentifierLikeSegment(segment: string): boolean {
  if (
    /(?:^|-)(?:mrn|patient|member|claim|case|encounter|visit|subscriber|policy|ssn|nhs)(?:-|$)/i.test(
      segment,
    ) &&
    segment.includes('-')
  ) {
    return true;
  }
  if (/^[0-9]+$/.test(segment) || /\d{3,}/.test(segment)) return true;
  if (/^[0-9a-f]{12,}$/i.test(segment)) return true;
  return segment.length > 48;
}

function normalizeTimestamp(
  cloudWatchTimestamp: number | undefined,
  structuredTimestamp: string | undefined,
): string | null {
  const timestamp =
    typeof cloudWatchTimestamp === 'number' && Number.isFinite(cloudWatchTimestamp)
      ? cloudWatchTimestamp
      : structuredTimestamp;
  if (timestamp === undefined) return null;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function httpStatus(value: number | undefined): number | null {
  return value !== undefined &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : null;
}

function nonNegativeNumber(value: number | undefined): number | null {
  return value !== undefined &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
    ? value
    : null;
}

export function maskIp(value: string | undefined): string | null {
  if (!value) return null;
  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (ipv4) {
    const octets = value.split('.').map(Number);
    return octets.every((octet) => octet >= 0 && octet <= 255)
      ? `${ipv4[1]}.${ipv4[2]}.${ipv4[3]}.xxx`
      : null;
  }
  if (/^[0-9a-f:]+$/i.test(value) && value.includes(':')) {
    const visible = value.split(':').filter(Boolean).slice(0, 3);
    return visible.length > 0 ? `${visible.join(':')}:****` : null;
  }
  return null;
}

function matchesSearch(event: OpsApiLogEvent, search: string): boolean {
  return Object.values(event).some(
    (value) =>
      value !== null && String(value).toLocaleLowerCase().includes(search),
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
