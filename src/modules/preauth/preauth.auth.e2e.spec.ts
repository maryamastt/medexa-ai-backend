import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import { AccountsService } from '../accounts/accounts.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { AuthGuard } from '../../common/guards/auth.guard';
import { PermissionGuard } from '../../common/guards/permission.guard';
import { ScopeGuard } from '../../common/guards/scope.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CognitoJwtVerifier } from '../../infrastructure/identity/cognito.guard';
import { DEV_TENANT_UUID } from '../../common/tenancy/tenant-context';
import { PreauthController } from './preauth.controller';
import { PreauthService } from './preauth.service';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

let httpBaseUrl: string;

describe('Preauth auth + scopes (e2e)', () => {
  let app: INestApplication;
  const orderId = 'c3a749a1-41dc-456e-a8d9-134f0a958a1b';
  const operationId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  const preauth = {
    status: jest.fn(() => ({ module: 'preauth', status: 'ready' })),
    listQueue: jest.fn(async () => ({ items: [], count: 0 })),
    getRequirement: jest.fn(async () => ({
      orderId,
      requirement: 'Required',
      policyRef: 'DEMO',
      requiredDocs: [],
      reason: 'matched',
      payerCode: 'DAMAN',
      serviceCode: '70551',
    })),
    assess: jest.fn(async () => ({
      operationId,
      status: 'SUCCEEDED',
      operation: {
        operationId,
        phase: 'SUCCEEDED',
        percentComplete: 100,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
      id: 'auth-1',
      orderId,
    })),
    getOperation: jest.fn(async () => ({
      operationId,
      status: 'SUCCEEDED',
      result: { id: 'auth-1', orderId },
    })),
    getByOrder: jest.fn(async () => ({ id: 'auth-1', orderId })),
    recordReview: jest.fn(async () => ({ reviewId: 'rev-1', reviewStatus: 'Approved' })),
    submit: jest.fn(async () => ({ submissionStatus: 'Submitted' })),
    runAgent: jest.fn(async () => ({ status: 'SUCCEEDED', dryRun: true })),
    runActivity: jest.fn(async () => ({ ok: true })),
  };

  const accounts = {
    findByCognitoSub: jest.fn(async (sub: string) => {
      if (sub === 'reader') {
        return principal(DEV_TENANT_UUID, [], 'guest');
      }
      if (sub === 'reviewer') {
        return principal(DEV_TENANT_UUID, ['reviewer']);
      }
      if (sub === 'integration') {
        return principal(DEV_TENANT_UUID, ['integration']);
      }
      return null;
    }),
  };

  const prevCognitoIssuer = process.env.COGNITO_ISSUER;

  beforeAll(async () => {
    process.env.AUTH_REQUIRED = 'true';
    // Header-based x-user-sub auth; Cognito issuer must be unset or AuthGuard demands Bearer.
    delete process.env.COGNITO_ISSUER;
    const module = await Test.createTestingModule({
      controllers: [PreauthController],
      providers: [
        { provide: PreauthService, useValue: preauth },
        { provide: AccountsService, useValue: accounts },
        { provide: PrismaService, useValue: { enabled: false } },
        { provide: TenancyService, useValue: { currentTenant: jest.fn() } },
        IdempotencyInterceptor,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'nodeEnv' ? 'development' : undefined,
          },
        },
        {
          provide: CognitoJwtVerifier,
          useValue: { verify: jest.fn() },
        },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: TenantGuard },
        { provide: APP_GUARD, useClass: ScopeGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
      ],
    }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    httpBaseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });

  afterAll(async () => {
    delete process.env.AUTH_REQUIRED;
    if (prevCognitoIssuer === undefined) delete process.env.COGNITO_ISSUER;
    else process.env.COGNITO_ISSUER = prevCognitoIssuer;
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 401 when x-user-sub is missing', async () => {
    const response = await fetch(`${httpBaseUrl}/preauth/queue`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      // §3.13 names the 401 code UNAUTHENTICATED. 'AUTHENTICATION_REQUIRED'
      // was this filter's own invention and appears nowhere in the catalogue.
      error: { code: 'UNAUTHENTICATED' },
    });
  });

  it('returns 403 when principal lacks preauth:read for queue', async () => {
    const response = await request('/preauth/queue', 'GET', 'reader');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      // §3.13: INSUFFICIENT_SCOPE — "Required scope not held by the principal".
      error: { code: 'INSUFFICIENT_SCOPE' },
    });
    expect(preauth.listQueue).not.toHaveBeenCalled();
  });

  it('allows reviewer to read queue and requirement', async () => {
    const queue = await request('/preauth/queue', 'GET', 'reviewer');
    expect(queue.status).toBe(200);
    expect(await queue.json()).toEqual({ items: [], count: 0 });
    expect(preauth.listQueue).toHaveBeenCalledWith(DEV_TENANT_UUID, {
      reviewStatus: undefined,
      includeNeedsAssess: true,
    });

    const requirement = await request(
      `/preauth/orders/${orderId}/requirement`,
      'GET',
      'reviewer',
    );
    expect(requirement.status).toBe(200);
    expect(preauth.getRequirement).toHaveBeenCalledWith(DEV_TENANT_UUID, orderId);
  });

  it('returns 202 assess with operationId for reviewer', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/assess`,
      'POST',
      'reviewer',
      {},
    );
    expect(response.status).toBe(202);
    const body = await response.json();
    expect(body.operationId).toBe(operationId);
    expect(preauth.assess).toHaveBeenCalledWith(
      DEV_TENANT_UUID,
      orderId,
      expect.any(String),
      undefined,
      {},
    );
  });

  it('forwards assess body options to service', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/assess`,
      'POST',
      'reviewer',
      { dryRun: true, factsOverride: { clinical: { conservative_care_weeks: 8 } } },
    );
    expect(response.status).toBe(202);
    expect(preauth.assess).toHaveBeenCalledWith(
      DEV_TENANT_UUID,
      orderId,
      expect.any(String),
      undefined,
      expect.objectContaining({ dryRun: true }),
    );
  });

  it('allows reviewer to record review (preauth:approve)', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/review`,
      'POST',
      'reviewer',
      { action: 'Approve' },
    );
    expect(response.status).toBe(201);
    expect(preauth.recordReview).toHaveBeenCalled();
  });

  it('blocks reader from submit (preauth:submit required)', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/submit`,
      'POST',
      'reader',
      {},
    );
    expect(response.status).toBe(403);
    expect(preauth.submit).not.toHaveBeenCalled();
  });

  it('allows reviewer to release packet (preauth:submit)', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/submit`,
      'POST',
      'reviewer',
      {},
    );
    expect(response.status).toBe(201);
    expect(preauth.submit).toHaveBeenCalled();
  });

  it('blocks reader from assess (preauth:write required)', async () => {
    const response = await request(
      `/preauth/orders/${orderId}/assess`,
      'POST',
      'reader',
      {},
    );
    expect(response.status).toBe(403);
    expect(preauth.assess).not.toHaveBeenCalled();
  });

  it('exposes operation polling endpoint for reviewers', async () => {
    const response = await request(
      `/preauth/operations/${operationId}`,
      'GET',
      'reviewer',
    );
    expect(response.status).toBe(200);
    expect(preauth.getOperation).toHaveBeenCalledWith(
      DEV_TENANT_UUID,
      operationId,
    );
  });

  it('accepts activities/run body without route param (integration scope)', async () => {
    const response = await request('/preauth/activities/run', 'POST', 'integration', {
      activity: 'assess',
      serviceOrderId: orderId,
    });
    expect(response.status).toBe(201);
    expect(preauth.runActivity).toHaveBeenCalledWith({
      tenantId: DEV_TENANT_UUID,
      activity: 'assess',
      serviceOrderId: orderId,
    });
  });
});

async function request(
  path: string,
  method: string,
  sub: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${httpBaseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-user-sub': sub },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
}

function principal(tenantId: string, permissions: string[], roleName?: string) {
  const role = roleName
    ?? (permissions.includes('integration')
      ? 'integration'
      : permissions.includes('reviewer')
        ? 'reviewer'
        : 'custom');
  return {
    id: `user-${tenantId}`,
    email: `${tenantId}@medexa.local`,
    tenant: { id: tenantId, name: tenantId, slug: tenantId },
    role: { id: 'role-1', name: role },
    permissions,
  };
}
