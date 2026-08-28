export type OpsListQuery = {
  windowMinutes: number;
  search?: string;
  status?: number;
  minStatus?: number;
  activityStatus?: string;
  limit: number;
  cursor?: string;
};

export type OpsClientFamily =
  | 'Chrome'
  | 'Edge'
  | 'Firefox'
  | 'Safari'
  | 'curl'
  | 'Postman'
  | 'AWS'
  | 'Other/Unknown';

export type OpsIntegrationErrorCategory =
  | 'Timeout'
  | 'Throttled'
  | 'Authorization'
  | 'Authentication'
  | 'Connection'
  | 'Unavailable'
  | 'Other/Unknown';

export type OpsApiLogEvent = {
  timestamp: string | null;
  method: string | null;
  route: string | null;
  status: number | null;
  sourceIp: string | null;
  protocol: string | null;
  userAgent: OpsClientFamily | null;
  requestId: string | null;
  responseLength: number | null;
  integrationStatus: number | null;
  integrationError: OpsIntegrationErrorCategory | null;
  latencyMs: number | null;
};

export type OpsApiLogPage = {
  generatedAt: string;
  windowMinutes: number;
  events: OpsApiLogEvent[];
  nextCursor?: string;
};
