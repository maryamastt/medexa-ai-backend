import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, jest } from '@jest/globals';
import { OpsActivityService } from './ops-activity.service';

const VALID_HMAC_KEY = Buffer.alloc(32, 9).toString('base64');
const CASE_ID = '11111111-1111-4111-8111-111111111111';
const VISIT_ID = '22222222-2222-4222-8222-222222222222';
const ROW_ID = '33333333-3333-4333-8333-333333333333';
const NEXT_ID = '44444444-4444-4444-8444-444444444444';
const AT = new Date('2026-08-27T12:00:00.000Z');

type Delegate = {
  findMany: jest.Mock<(args?: unknown) => Promise<unknown[]>>;
};

function createService(
  rows: {
    agents?: unknown[];
    audits?: unknown[];
    logins?: unknown[];
  } = {},
  keys: { hmacKey?: string } = {},
) {
  const agentRun: Delegate = {
    findMany: jest.fn(async (): Promise<unknown[]> => rows.agents ?? []),
  };
  const auditEvent: Delegate = {
    findMany: jest.fn(async (): Promise<unknown[]> => rows.audits ?? []),
  };
  const loginAudit: Delegate = {
    findMany: jest.fn(async (): Promise<unknown[]> => rows.logins ?? []),
  };
  const prisma = { raw: { agentRun, auditEvent, loginAudit } };
  const hmacKey = keys.hmacKey ?? VALID_HMAC_KEY;
  const config = {
    get: jest.fn((name: string) => {
      if (name === 'PHI_HMAC_KEY') return hmacKey;
      return undefined;
    }),
  };

  return {
    service: new OpsActivityService(prisma as never, config as never),
    agentRun,
    auditEvent,
    loginAudit,
  };
}

function agentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ROW_ID,
    caseId: CASE_ID,
    visitId: VISIT_ID,
    agent: 'ambient_scribe',
    status: 'Completed',
    modelProvider: 'aws-bedrock',
    startedAt: AT,
    completedAt: new Date(AT.getTime() + 2500),
    inputTokens: 120,
    outputTokens: 45,
    errorMessage: '',
    createdAt: AT,
    ...overrides,
  };
}

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ROW_ID,
    caseId: CASE_ID,
    actor: 'system:reconciliation-agent',
    action: 'VARIANCE_RESOLVED',
    reasonCategory: 'agent-gap',
    occurredAt: AT,
    ...overrides,
  };
}

function loginRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ROW_ID,
    event: 'LOGIN_FAILED',
    emailAttempted: 'reviewer@example.com',
    ip: '203.0.113.42',
    userAgent: 'Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36',
    reason: 'Invalid password',
    occurredAt: AT,
    ...overrides,
  };
}

function queryArgument(delegate: Delegate, call = 0) {
  return delegate.findMany.mock.calls[call][0] as {
    where: { AND: Array<Record<string, unknown>> };
    orderBy: Array<Record<string, string>>;
    take: number;
    select: Record<string, unknown>;
  };
}

describe('OpsActivityService privacy mapping', () => {
  it('maps agents through fixed field classifications and pseudonymous cases', async () => {
    const { service } = createService({
      agents: [
        agentRow({
          executionMetadata: { patientName: 'Do Not Return' },
          tenantId: '55555555-5555-4555-8555-555555555555',
        }),
      ],
    });

    const first = await service.listAgents({ windowMinutes: 15, limit: 10 });
    const second = await service.listAgents({ windowMinutes: 15, limit: 10 });

    expect(first.items[0]).toEqual({
      agent: 'ambient_scribe',
      status: 'Completed',
      modelProvider: 'aws-bedrock',
      durationMs: 2500,
      inputTokens: 120,
      outputTokens: 45,
      error: null,
      reference: { type: 'case', value: expect.stringMatching(/^case_[0-9a-f]{16}$/) },
      startedAt: '2026-08-27T12:00:00.000Z',
      completedAt: '2026-08-27T12:00:02.500Z',
      createdAt: '2026-08-27T12:00:00.000Z',
    });
    expect(second.items[0].reference).toEqual(first.items[0].reference);
    expect(JSON.stringify(first)).not.toMatch(
      /11111111|22222222|33333333|55555555|Do Not Return/,
    );
  });

  it.each([
    'JaneDoe',
    'eyJhbGciOiJIUzI1NiJ9.payload.signature',
    'AKIAIOSFODNN7EXAMPLE',
  ])('never returns arbitrary agent text: %s', async (unsafe) => {
    const { service } = createService({
      agents: [
        agentRow({
          agent: unsafe,
          status: unsafe,
          modelProvider: unsafe,
          caseId: null,
          visitId: null,
        }),
      ],
    });

    const result = await service.listAgents({ windowMinutes: 15, limit: 10 });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        agent: 'Other/Unknown',
        status: 'Other/Unknown',
        modelProvider: 'Other/Unknown',
      }),
    );
    expect(JSON.stringify(result)).not.toContain(unsafe);
  });

  it('returns only a role/category for actors and fixed audit classifications', async () => {
    const { service } = createService({
      audits: [
        auditRow({
          detail: 'patient Jane Doe',
          reasonNotes: 'secret',
          hash: Buffer.from('hash'),
        }),
      ],
    });

    const result = await service.listAuditEvents({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.items).toEqual([
      {
        actor: 'Agent',
        action: 'Variance Resolved',
        resource: {
          type: 'case',
          value: expect.stringMatching(/^case_[0-9a-f]{16}$/),
        },
        category: 'Agent gap',
        timestamp: '2026-08-27T12:00:00.000Z',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /reconciliation-agent|Jane Doe|secret|11111111|33333333/,
    );
  });

  it.each([
    ['CLAIM_ACKNOWLEDGED', 'Claim Acknowledged'],
    ['CLAIM_REJECTED', 'Claim Rejected'],
    ['CLAIM_SIGNED', 'Claim Signed'],
    ['CLAIM_SUBMITTED', 'Claim Submitted'],
    ['CLAIM_SCRUB_BLOCKED', 'Claim Scrub Blocked'],
    ['CLAIM_SCRUB_PASSED', 'Claim Scrub Passed'],
    ['CLAIM_REJECTION_ESCALATED', 'Claim Rejection Escalated'],
    ['CLAIM_ASSEMBLED', 'Claim Assembled'],
    ['PAYMENT_POSTED', 'Payment Posted'],
    ['VARIANCE_FLAGGED', 'Variance Flagged'],
    ['VARIANCE_RESOLVED', 'Variance Resolved'],
    ['RESUBMISSION', 'Resubmission'],
  ])('classifies persisted audit action %s', async (action, display) => {
    const { service } = createService({
      audits: [auditRow({ action, caseId: null })],
    });

    const result = await service.listAuditEvents({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.items[0].action).toBe(display);
  });

  it.each([
    'JaneDoe',
    'eyJhbGciOiJIUzI1NiJ9.payload.signature',
    'AKIAIOSFODNN7EXAMPLE',
  ])('generalizes arbitrary audit identity and labels: %s', async (unsafe) => {
    const { service } = createService({
      audits: [
        auditRow({
          actor: unsafe,
          action: unsafe,
          reasonCategory: unsafe,
          caseId: null,
        }),
      ],
    });

    const result = await service.listAuditEvents({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        actor: 'Other/Unknown',
        action: 'Other/Unknown',
        category: 'Other/Unknown',
      }),
    );
    expect(JSON.stringify(result)).not.toContain(unsafe);
  });

  it('classifies login fields and never returns raw identity text', async () => {
    const { service } = createService({ logins: [loginRow()] });

    const result = await service.listLoginActivity({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.items).toEqual([
      {
        event: 'Login failed',
        email: 'r***@e***.com',
        ip: '203.0.113.xxx',
        userAgent: 'Chrome',
        failureReason: 'InvalidCredentials',
        timestamp: '2026-08-27T12:00:00.000Z',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /LOGIN_FAILED|reviewer@example|203\.0\.113\.42|Chrome\/128|33333333/,
    );
  });

  it.each([
    'JaneDoe',
    'eyJhbGciOiJIUzI1NiJ9.payload.signature',
    'AKIAIOSFODNN7EXAMPLE',
  ])('generalizes arbitrary login event text: %s', async (unsafe) => {
    const { service } = createService({
      logins: [loginRow({ event: unsafe, userAgent: unsafe, reason: unsafe })],
    });

    const result = await service.listLoginActivity({
      windowMinutes: 60,
      limit: 10,
    });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        event: 'Other/Unknown',
        userAgent: 'Other/Unknown',
        failureReason: 'Other/Unknown',
      }),
    );
    expect(JSON.stringify(result)).not.toContain(unsafe);
  });

  it('pseudonymizes visit IDs with a stable fixed prefix', async () => {
    const { service } = createService({
      agents: [agentRow({ caseId: null, visitId: VISIT_ID })],
    });

    const first = await service.listAgents({ windowMinutes: 15, limit: 10 });
    const second = await service.listAgents({ windowMinutes: 15, limit: 10 });

    expect(first.items[0].reference).toEqual({
      type: 'visit',
      value: expect.stringMatching(/^visit_[0-9a-f]{16}$/),
    });
    expect(second.items[0].reference).toEqual(first.items[0].reference);
    expect(JSON.stringify(first)).not.toContain(VISIT_ID);
  });

  it('derives pseudonyms from PHI_HMAC_KEY', async () => {
    const rows = { agents: [agentRow()] };
    const first = await createService(rows, {
      hmacKey: Buffer.alloc(32, 2).toString('base64'),
    }).service.listAgents({ windowMinutes: 15, limit: 10 });
    const sameHmac = await createService(rows, {
      hmacKey: Buffer.alloc(32, 2).toString('base64'),
    }).service.listAgents({ windowMinutes: 15, limit: 10 });
    const differentHmac = await createService(rows, {
      hmacKey: Buffer.alloc(32, 4).toString('base64'),
    }).service.listAgents({ windowMinutes: 15, limit: 10 });

    expect(sameHmac.items[0].reference).toEqual(first.items[0].reference);
    expect(differentHmac.items[0].reference).not.toEqual(
      first.items[0].reference,
    );
  });

  it('caps durations to seven days and never returns unsafe values', async () => {
    const { service } = createService({
      agents: [
        agentRow({
          completedAt: new Date(AT.getTime() + 365 * 24 * 60 * 60 * 1000),
          inputTokens: -1,
          outputTokens: Number.MAX_SAFE_INTEGER + 1,
        }),
        agentRow({
          id: NEXT_ID,
          startedAt: new Date(AT.getTime() + 1000),
          completedAt: AT,
          caseId: null,
          visitId: null,
        }),
      ],
    });

    const result = await service.listAgents({ windowMinutes: 15, limit: 10 });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        durationMs: 604_800_000,
        inputTokens: 0,
        outputTokens: 0,
      }),
    );
    expect(result.items[1].durationMs).toBe(0);
    expect(Number.isSafeInteger(result.items[0].durationMs)).toBe(true);
  });
});

describe('OpsActivityService filters', () => {
  it.each([
    ['agents', 'completed', 'status', 'Completed'],
    ['audits', 'claim acknowledged', 'action', 'CLAIM_ACKNOWLEDGED'],
    ['logins', 'LOGIN FAILED', 'event', 'LOGIN_FAILED'],
  ])(
    'round-trips display activityStatus for %s',
    async (kind, activityStatus, field, persisted) => {
      const setup = createService();
      if (kind === 'agents') {
        await setup.service.listAgents({
          windowMinutes: 15,
          limit: 10,
          activityStatus,
        });
      } else if (kind === 'audits') {
        await setup.service.listAuditEvents({
          windowMinutes: 15,
          limit: 10,
          activityStatus,
        });
      } else {
        await setup.service.listLoginActivity({
          windowMinutes: 15,
          limit: 10,
          activityStatus,
        });
      }
      const delegate =
        kind === 'agents'
          ? setup.agentRun
          : kind === 'audits'
            ? setup.auditEvent
            : setup.loginAudit;

      expect(JSON.stringify(queryArgument(delegate).where)).toContain(
        `"${field}":{"equals":"${persisted}"`,
      );
    },
  );

  it('matches both persisted login-success aliases from the displayed filter', async () => {
    const { service, loginAudit } = createService({
      logins: [
        loginRow({ event: 'LOGIN_SUCCESS' }),
        loginRow({ id: NEXT_ID, event: 'LOGIN_SUCCEEDED' }),
      ],
    });

    const result = await service.listLoginActivity({
      windowMinutes: 15,
      limit: 10,
      activityStatus: 'Login succeeded',
    });

    expect(queryArgument(loginAudit).where.AND).toContainEqual({
      event: {
        in: ['LOGIN_SUCCEEDED', 'LOGIN_SUCCESS'],
        mode: 'insensitive',
      },
    });
    expect(result.items.map((item) => item.event)).toEqual([
      'Login succeeded',
      'Login succeeded',
    ]);
  });

  it.each(['JaneDoe', 'AKIAIOSFODNN7EXAMPLE', 'not-a-real-status'])(
    'rejects arbitrary activityStatus without querying: %s',
    async (activityStatus) => {
      const { service, agentRun } = createService();

      await expect(
        service.listAgents({
          windowMinutes: 15,
          limit: 10,
          activityStatus,
        }),
      ).rejects.toEqual(
        new BadRequestException('Invalid operations request'),
      );
      expect(agentRun.findMany).not.toHaveBeenCalled();
    },
  );

  it('caps search and sends it only to documented agent fields', async () => {
    const { service, agentRun } = createService();
    await service.listAgents({
      windowMinutes: 15,
      limit: 10,
      search: `ambient${'x'.repeat(500)}`,
    });

    const serialized = JSON.stringify(queryArgument(agentRun).where);
    expect(serialized).toContain('"agent":{"contains":"ambient');
    expect(serialized).toContain('"status":{"contains":"ambient');
    expect(serialized).toContain('"modelProvider":{"contains":"ambient');
    expect(serialized).not.toContain('x'.repeat(121));
  });

  it('searches only allowlisted audit and login result fields', async () => {
    const { service, auditEvent, loginAudit } = createService();
    await service.listAuditEvents({
      windowMinutes: 15,
      limit: 10,
      search: 'variance',
    });
    await service.listLoginActivity({
      windowMinutes: 15,
      limit: 10,
      search: 'failed',
    });

    const auditWhere = JSON.stringify(queryArgument(auditEvent).where);
    const loginWhere = JSON.stringify(queryArgument(loginAudit).where);
    expect(auditWhere).toContain('"action":{"contains":"variance"');
    expect(auditWhere).not.toMatch(/detail|reasonNotes|hash/);
    expect(loginWhere).toContain('"event":{"contains":"failed"');
    expect(loginWhere).not.toMatch(/reason|userAgent/);
  });
});

describe('OpsActivityService signed pagination', () => {
  it.each([
    ['agents', 'createdAt'],
    ['audits', 'occurredAt'],
    ['logins', 'occurredAt'],
  ])(
    'signs and applies stable %s cursors using %s',
    async (kind, timeField) => {
      const rows =
        kind === 'agents'
          ? { agents: [agentRow(), agentRow({ id: NEXT_ID })] }
          : kind === 'audits'
            ? { audits: [auditRow(), auditRow({ id: NEXT_ID })] }
            : { logins: [loginRow(), loginRow({ id: NEXT_ID })] };
      const setup = createService(rows);
      const firstPage =
        kind === 'agents'
          ? await setup.service.listAgents({ windowMinutes: 15, limit: 1 })
          : kind === 'audits'
            ? await setup.service.listAuditEvents({
                windowMinutes: 15,
                limit: 1,
              })
            : await setup.service.listLoginActivity({
                windowMinutes: 15,
                limit: 1,
              });

      expect(firstPage.nextCursor).toBeDefined();
      expect(firstPage.nextCursor).not.toContain(ROW_ID);
      const [payload, signature] = firstPage.nextCursor!.split('.');
      expect(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).toEqual({
        v: 1,
        k: kind,
        t: AT.toISOString(),
        i: ROW_ID,
      });
      expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const delegate =
        kind === 'agents'
          ? setup.agentRun
          : kind === 'audits'
            ? setup.auditEvent
            : setup.loginAudit;
      delegate.findMany.mockResolvedValueOnce([]);
      if (kind === 'agents') {
        await setup.service.listAgents({
          windowMinutes: 15,
          limit: 1,
          cursor: firstPage.nextCursor,
        });
      } else if (kind === 'audits') {
        await setup.service.listAuditEvents({
          windowMinutes: 15,
          limit: 1,
          cursor: firstPage.nextCursor,
        });
      } else {
        await setup.service.listLoginActivity({
          windowMinutes: 15,
          limit: 1,
          cursor: firstPage.nextCursor,
        });
      }

      const secondWhere = JSON.stringify(queryArgument(delegate, 1).where);
      expect(secondWhere).toContain(`"${timeField}"`);
      expect(secondWhere).toContain(ROW_ID);
      expect(secondWhere).toContain(AT.toISOString());
    },
  );

  it('uses occurredAt consistently for audit window, ordering, and cursor', async () => {
    const { service, auditEvent } = createService({
      audits: [auditRow(), auditRow({ id: NEXT_ID })],
    });
    await service.listAuditEvents({ windowMinutes: 15, limit: 1 });

    const query = queryArgument(auditEvent);
    expect(query.orderBy).toEqual([{ occurredAt: 'desc' }, { id: 'desc' }]);
    expect(JSON.stringify(query.where)).toContain(
      '"occurredAt":{"gte":',
    );
    expect(JSON.stringify(query.where)).not.toContain('createdAt');
    expect(query.select).not.toHaveProperty('createdAt');
  });

  it('rejects tampered and wrong-kind cursors with one generic error', async () => {
    const setup = createService({
      agents: [agentRow(), agentRow({ id: NEXT_ID })],
    });
    const page = await setup.service.listAgents({
      windowMinutes: 15,
      limit: 1,
    });
    const cursor = page.nextCursor!;
    const replacement = cursor[0] === 'A' ? 'B' : 'A';
    const tampered = `${replacement}${cursor.slice(1)}`;

    await expect(
      setup.service.listAgents({
        windowMinutes: 15,
        limit: 1,
        cursor: tampered,
      }),
    ).rejects.toEqual(new BadRequestException('Invalid operations request'));
    await expect(
      setup.service.listAuditEvents({
        windowMinutes: 15,
        limit: 1,
        cursor,
      }),
    ).rejects.toEqual(new BadRequestException('Invalid operations request'));
  });

  it.each(['not-a-cursor', 'a.b.c', '***.***', '.'])(
    'rejects malformed cursor generically without querying: %s',
    async (cursor) => {
      const { service, agentRun } = createService();

      await expect(
        service.listAgents({ windowMinutes: 15, limit: 10, cursor }),
      ).rejects.toEqual(new BadRequestException('Invalid operations request'));
      expect(agentRun.findMany).not.toHaveBeenCalled();
    },
  );

  it.each(['', Buffer.alloc(31, 1).toString('base64'), 'not-base64'])(
    'rejects missing or invalid HMAC key generically',
    async (key) => {
      const { service, agentRun } = createService({}, { hmacKey: key });

      await expect(
        service.listAgents({ windowMinutes: 15, limit: 10 }),
      ).rejects.toEqual(
        new BadRequestException('Invalid operations request'),
      );
      expect(agentRun.findMany).not.toHaveBeenCalled();
    },
  );
});

describe('OpsActivityService failures', () => {
  it('replaces Prisma failures with a generic operations error', async () => {
    const { service, loginAudit } = createService();
    loginAudit.findMany.mockRejectedValueOnce(
      new Error('password=secret DATABASE_URL=postgres://private'),
    );

    await expect(
      service.listLoginActivity({ windowMinutes: 15, limit: 10 }),
    ).rejects.toEqual(
      new ServiceUnavailableException(
        'Operations activity data is unavailable',
      ),
    );
  });
});
