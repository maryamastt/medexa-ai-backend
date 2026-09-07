import 'reflect-metadata';
import { FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { afterEach, describe, expect, it } from '@jest/globals';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OpsListQueryDto } from '../dto/ops-list-query.dto';
import { OpsApiLogsService } from './ops-api-logs.service';

describe('OpsApiLogsService', () => {
  const originalLogGroup = process.env.OPS_API_ACCESS_LOG_GROUP;

  afterEach(() => {
    if (originalLogGroup === undefined) {
      delete process.env.OPS_API_ACCESS_LOG_GROUP;
    } else {
      process.env.OPS_API_ACCESS_LOG_GROUP = originalLogGroup;
    }
  });

  it('reads the bounded window from CloudWatch', async () => {
    const commands: FilterLogEventsCommand[] = [];
    const client = {
      send: async (command: FilterLogEventsCommand) => {
        commands.push(command);
        return { events: [], nextToken: 'cloudwatch-next-token' };
      },
    };
    const service = new OpsApiLogsService(client as never);

    const result = await service.list({
      windowMinutes: 30,
      limit: 25,
    });

    expect(commands).toHaveLength(1);
    expect(commands[0]).toBeInstanceOf(FilterLogEventsCommand);
    expect(commands[0].input).toEqual(
      expect.objectContaining({
        logGroupName: '/medexa/dev/api-gateway',
        limit: 100,
        interleaved: true,
      }),
    );
    expect(commands[0].input.filterPattern).toBeUndefined();
    expect(commands[0].input.startTime).toBeGreaterThan(
      Date.now() - 31 * 60_000,
    );
    expect(result.events).toEqual([]);
    expect(result.nextCursor).toBeUndefined();
  });

  it('keeps health/ops events, drops OPTIONS noise, and returns newest first', async () => {
    const commands: FilterLogEventsCommand[] = [];
    const makeEvent = (
      status: number,
      routeKey: string,
      method = 'GET',
      timestamp = Date.now(),
    ) => ({
      timestamp,
      message: JSON.stringify({
        method,
        routeKey,
        status,
        requestId: '123e4567-e89b-12d3-a456-426614174000',
      }),
    });
    const client = {
      send: async (command: FilterLogEventsCommand) => {
        commands.push(command);
        return {
          events: [
            makeEvent(200, 'GET /api/v1/health/ready', 'GET', 1_000),
            makeEvent(500, 'GET /api/v1/ops/live', 'GET', 2_000),
            makeEvent(500, 'OPTIONS /patients', 'OPTIONS', 3_000),
            makeEvent(502, 'GET /patients', 'GET', 4_000),
            makeEvent(503, 'POST /claims', 'POST', 5_000),
          ],
        };
      },
    };

    const result = await new OpsApiLogsService(client as never).list({
      windowMinutes: 120,
      limit: 10,
      minStatus: 500,
    });

    expect(commands[0].input.filterPattern).toBe('{ $.status >= 500 }');
    expect(result.events.map((e) => e.route)).toEqual([
      '/claims',
      '/patients',
      '/api/v1/ops/live',
    ]);
    expect(result.events[0].status).toBe(503);
  });

  it('includes health ready events when no status filter is set', async () => {
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: 2_000,
            message: JSON.stringify({
              method: 'GET',
              routeKey: 'GET /api/v1/health/ready',
              path: '/api/v1/health/ready',
              status: 200,
              requestId: '123e4567-e89b-12d3-a456-426614174000',
            }),
          },
          {
            timestamp: 1_000,
            message: JSON.stringify({
              method: 'GET',
              routeKey: 'GET /',
              path: '/',
              status: 200,
              requestId: '123e4567-e89b-12d3-a456-426614174001',
            }),
          },
        ],
      }),
    };

    const result = await new OpsApiLogsService(client as never).list({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.events.map((e) => e.route)).toEqual([
      '/api/v1/health/ready',
      '/',
    ]);
  });
  it('normalizes only allowlisted fields, masks IPs, and removes query strings', async () => {
    const message = JSON.stringify({
      timestamp: '2026-08-27T12:00:00.000Z',
      method: 'GET',
      path: '/patients?token=do-not-return',
      routeKey: 'GET /patients',
      status: '200',
      sourceIp: '203.0.113.42',
      protocol: 'HTTP/1.1',
      userAgent: 'Browser\u0000 Agent',
      requestId: '123e4567-e89b-12d3-a456-426614174000',
      responseLength: '321',
      integrationStatus: '200',
      integrationError: 'none',
      responseLatency: '18',
      authorization: 'Bearer secret',
      requestBody: 'patient diagnosis',
      databaseUrl: 'postgres://secret',
    });
    const client = {
      send: async () => ({
        events: [{ timestamp: Date.parse('2026-08-27T12:00:00.000Z'), message }],
      }),
    };

    const result = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 100,
    });

    expect(result.events).toEqual([
      {
        timestamp: '2026-08-27T12:00:00.000Z',
        method: 'GET',
        route: '/patients',
        status: 200,
        sourceIp: '203.0.113.xxx',
        protocol: 'HTTP/1.1',
        userAgent: 'Other/Unknown',
        requestId: '123e4567-e89b-12d3-a456-426614174000',
        responseLength: 321,
        integrationStatus: 200,
        integrationError: null,
        latencyMs: 18,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /authorization|secret|diagnosis|postgres|token=/i,
    );
  });

  it('drops malformed messages without leaking their raw contents', async () => {
    const secret = 'Bearer raw-secret patient-diagnosis';
    const client = {
      send: async () => ({
        events: [
          { timestamp: Date.now(), message: `{not-json ${secret}` },
          { timestamp: Date.now(), message: JSON.stringify(['not', 'object']) },
        ],
      }),
    };

    const result = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });

    expect(result.events).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('preserves only UUID-shaped API Gateway request IDs', async () => {
    const validRequestId = '123e4567-e89b-12d3-a456-426614174000';
    const rejectedRequestIds = [
      'Jane Doe DOB 1990-01-02',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJKYW5lIERvZSJ9.signature',
      'AKIAIOSFODNN7EXAMPLE',
      'request-123',
    ];
    const newestTimestamp = Date.now();
    const client = {
      send: async () => ({
        events: [validRequestId, ...rejectedRequestIds].map((requestId, index) => ({
          timestamp: newestTimestamp - index,
          message: JSON.stringify({ routeKey: 'GET /patients', requestId }),
        })),
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });
    const serialized = JSON.stringify(events);

    expect(events.map((event) => event.requestId)).toEqual([
      validRequestId,
      null,
      null,
      null,
      null,
    ]);
    for (const rejected of rejectedRequestIds) {
      expect(serialized).not.toContain(rejected);
    }
  });

  it('sanitizes and caps every returned string, including IPv6', async () => {
    const longText = `<script>apiKey=very-secret ${'x'.repeat(600)}`;
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              method: `${'G'.repeat(40)}\r\n`,
              routeKey: `GET /safe?authorization=secret`,
              sourceIp: '2001:db8:85a3::8a2e:370:7334',
              protocol: longText,
              userAgent: longText,
              requestId: longText,
              integrationError: longText,
            }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });
    const event = events[0];

    for (const value of Object.values(event)) {
      if (typeof value === 'string') {
        expect(value.length).toBeLessThanOrEqual(256);
        expect(value).not.toMatch(/[\r\n<>]/);
        expect(value).not.toContain('very-secret');
      }
    }
    expect(event.sourceIp).toBe('2001:db8:85a3:****');
    expect(event.route).toBeNull();
  });

  it('masks emails and redacts secrets and healthcare identifiers from free text', async () => {
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              method: 'GET api_key=method-secret',
              routeKey: 'GET /patients/{patientId}',
              path: '/patients/Jane-Doe-MRN-998877',
              protocol: 'HTTP/1.1 token=protocol-secret',
              userAgent:
                'Portal patient@example.org api_key=ua-secret Cookie=session-secret MRN ZX-44 NHS 1234567890',
              requestId: 'request-123',
              integrationError:
                'Claim failed for member_id=MEM-444 claim-number=CLM-999 contact=doctor@hospital.test Authorization: Bearer error-secret',
            }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });
    const event = events[0];
    const serialized = JSON.stringify(event);

    expect(event.method).toBeNull();
    expect(event.protocol).toBeNull();
    expect(event.route).toBe('/patients/{param}');
    expect(event.userAgent).toBe('Other/Unknown');
    expect(event.integrationError).toBe('Authorization');
    expect(serialized).not.toMatch(
      /method-secret|protocol-secret|ua-secret|session-secret|ZX-44|1234567890|MEM-444|CLM-999|error-secret|patient@example|doctor@hospital/i,
    );
  });

  it('redacts complete quoted and multi-word credential-bearing values', async () => {
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              routeKey: 'GET /patients',
              userAgent:
                'Client password="very secret", email="quoted.user@example.com", Cookie: "session=abc 123; auth=other-secret"',
              integrationError:
                "Authorization: ApiKey secret-value, token=unquoted value with spaces, x-api-key='two word secret', request rejected",
            }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });
    const serialized = JSON.stringify(events[0]);

    expect(events[0].userAgent).toBe('Other/Unknown');
    expect(events[0].integrationError).toBe('Authorization');
    expect(serialized).not.toMatch(
      /very secret|ApiKey secret-value|unquoted value|two word secret|session=abc|other-secret|quoted\.user@example/i,
    );
  });

  it('classifies clients and integration errors without returning raw text', async () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJKYW5lIERvZSJ9.signature-value';
    const awsKey = 'AKIAIOSFODNN7EXAMPLE';
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              routeKey: 'GET /patients',
              userAgent: `Mozilla Chrome/140.0 Jane Doe DOB 1990-01-02 ${jwt} ${awsKey}`,
              integrationError: `Upstream timed out for Jane Doe DOB 1990-01-02 ${jwt} ${awsKey}`,
            }),
          },
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              routeKey: 'GET /patients',
              userAgent: `PrivateClient Jane Doe DOB 1990-01-02 ${jwt}`,
              integrationError: `Unhandled Jane Doe DOB 1990-01-02 ${awsKey}`,
            }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });
    const serialized = JSON.stringify(events);

    expect(events[0]).toEqual(
      expect.objectContaining({
        userAgent: 'Chrome',
        integrationError: 'Timeout',
      }),
    );
    expect(events[1]).toEqual(
      expect.objectContaining({
        userAgent: 'Other/Unknown',
        integrationError: 'Other/Unknown',
      }),
    );
    expect(serialized).not.toMatch(
      /Jane Doe|DOB|1990-01-02|eyJhbGci|signature-value|AKIAIOSFODNN7EXAMPLE|Chrome\/140|PrivateClient|Unhandled/,
    );
  });

  it.each([
    ['Chrome/140.0', 'Chrome'],
    ['Chrome/140.0 Edg/140.0', 'Edge'],
    ['Firefox/141.0', 'Firefox'],
    ['Version/18.0 Safari/605.1', 'Safari'],
    ['curl/8.14.1', 'curl'],
    ['PostmanRuntime/7.45.0', 'Postman'],
    ['aws-sdk-js/3.0', 'AWS'],
    ['PrivateClient/9.9', 'Other/Unknown'],
  ])('returns only the client family for %s', async (userAgent, family) => {
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({ routeKey: 'GET /patients', userAgent }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });

    expect(events[0].userAgent).toBe(family);
    expect(JSON.stringify(events[0])).not.toContain(userAgent);
  });

  it.each([
    [
      'GET /patients/MRN-998877',
      '/patients/MRN-998877',
      'GET',
      '/patients/{segment}',
    ],
    [
      'GET /cases/550e8400-e29b-41d4-a716-446655440000',
      undefined,
      'GET',
      '/cases/{segment}',
    ],
    [
      'GET /patients/jane-doe',
      undefined,
      'GET',
      '/patients/{segment}',
    ],
    [
      'FETCH /patients/{patientId}',
      '/patients/PAT-123456',
      null,
      '/patients/{id}',
    ],
    [
      'POST /patients/{patientId}/claims/{proxy+}',
      undefined,
      'POST',
      '/patients/{param}/claims/{param}',
    ],
    [
      'GET /patients/{JaneDoe}',
      undefined,
      'GET',
      '/patients/{param}',
    ],
  ])(
    'validates and safely normalizes routeKey %s',
    async (routeKey, path, expectedMethod, expectedRoute) => {
      const client = {
        send: async () => ({
          events: [
            {
              timestamp: Date.now(),
              message: JSON.stringify({ routeKey, path }),
            },
          ],
        }),
      };

      const { events } = await new OpsApiLogsService(client as never).list({
        windowMinutes: 15,
        limit: 10,
      });

      expect(events[0]).toEqual(
        expect.objectContaining({
          method: expectedMethod,
          route: expectedRoute,
        }),
      );
      expect(JSON.stringify(events[0])).not.toMatch(
        /MRN-998877|550e8400-e29b-41d4-a716-446655440000|jane-doe|PAT-123456|JaneDoe|patientId|proxy/,
      );
    },
  );

  it('shows the real API path for HTTP API catch-all /{proxy+} routes', async () => {
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({
              routeKey: 'ANY /{proxy+}',
              method: 'POST',
              path: '/api/v1/demo/run-live-pipeline/',
              status: 200,
            }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });

    expect(events[0].route).toBe('/api/v1/demo/run-live-pipeline');
    expect(events[0].method).toBe('POST');
  });

  it('keeps static API path when no route template is available; redacts ids only', async () => {
    const rawPath =
      '/patients/Jane-Doe/claims/CLM-123456?api_key=path-secret';
    const client = {
      send: async () => ({
        events: [
          {
            timestamp: Date.now(),
            message: JSON.stringify({ method: 'GET', path: rawPath }),
          },
        ],
      }),
    };

    const { events } = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
    });

    expect(events[0].route).toBe('/patients/{segment}/claims/{id}');
    expect(JSON.stringify(events[0])).not.toMatch(
      /Jane-Doe|CLM-123456|path-secret/i,
    );
  });

  it('filters normalized events by HTTP status and case-insensitive search', async () => {
    const makeEvent = (status: number, route: string, requestId: string) => ({
      timestamp: Date.now(),
      message: JSON.stringify({
        method: 'GET',
        routeKey: `GET ${route}`,
        status,
        requestId,
      }),
    });
    const commands: FilterLogEventsCommand[] = [];
    const client = {
      send: async (command: FilterLogEventsCommand) => {
        commands.push(command);
        return {
          events: [
            makeEvent(200, '/visits', 'one'),
            makeEvent(404, '/patients', 'request-match'),
            makeEvent(404, '/claims', 'three'),
          ],
        };
      },
    };

    const result = await new OpsApiLogsService(client as never).list({
      windowMinutes: 15,
      limit: 10,
      status: 404,
      search: 'PATIENT',
    });

    expect(commands[0].input.filterPattern).toBe('{ $.status = 404 }');
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toEqual(
      expect.objectContaining({ route: '/patients', status: 404 }),
    );
  });
});

describe('OpsListQueryDto', () => {
  it('accepts and transforms bounded list query values', async () => {
    const dto = plainToInstance(OpsListQueryDto, {
      windowMinutes: '129600',
      search: 'patients',
      status: '503',
      minStatus: '500',
      activityStatus: 'Completed',
      limit: '200',
      cursor: 'cloudwatch-token',
    });

    await expect(validate(dto)).resolves.toEqual([]);
    expect(dto).toEqual(
      expect.objectContaining({
        windowMinutes: 129600,
        status: 503,
        minStatus: 500,
        activityStatus: 'Completed',
        limit: 200,
      }),
    );
  });

  it.each([
    [{ windowMinutes: '0' }, 'window'],
    [{ windowMinutes: '129601' }, 'window'],
    [{ search: 'x'.repeat(121) }, 'search'],
    [{ status: '99' }, 'status'],
    [{ status: '600' }, 'status'],
    [{ minStatus: '99' }, 'min status'],
    [{ activityStatus: 'x'.repeat(33) }, 'activity status'],
    [{ limit: '0' }, 'limit'],
    [{ limit: '201' }, 'limit'],
    [{ cursor: 'x'.repeat(2049) }, 'cursor'],
  ])('rejects out-of-bounds %s (%s)', async (input, _label) => {
    const dto = plainToInstance(OpsListQueryDto, input);
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
