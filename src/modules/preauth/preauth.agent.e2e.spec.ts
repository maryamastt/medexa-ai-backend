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

describe('Preauth agent run (e2e)', () => {
  let app: INestApplication;
  const orderId = 'c3a749a1-41dc-456e-a8d9-134f0a958a1b';

  const agentResult = {
    agentKey: 'preauth',
    status: 'SUCCEEDED',
    mode: 'Shadow',
    dryRun: true,
    plan: { steps: ['assess'] },
    steps: [{ tool: 'assess', ok: true }],
  };

  const preauth = {
    runAgent: jest.fn(async () => agentResult),
  };

  const accounts = {
    findByCognitoSub: jest.fn(async (sub: string) => {
      if (sub === 'agent-runner') {
        return principal(DEV_TENANT_UUID, ['reviewer']);
      }
      if (sub === 'reader') {
        return principal(DEV_TENANT_UUID, [], 'guest');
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

  it('allows agent:run scope for POST /preauth/agent/run', async () => {
    const response = await request('/preauth/agent/run', 'POST', 'agent-runner', {
      serviceOrderId: orderId,
      dryRun: true,
      payer: 'DAMAN',
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.status).toBe('SUCCEEDED');
    expect(body.dryRun).toBe(true);
    expect(preauth.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: DEV_TENANT_UUID,
        serviceOrderId: orderId,
        dryRun: true,
      }),
    );
  });

  it('blocks reader without agent:run scope', async () => {
    const response = await request('/preauth/agent/run', 'POST', 'reader', {
      serviceOrderId: orderId,
      dryRun: true,
    });
    expect(response.status).toBe(403);
    expect(preauth.runAgent).not.toHaveBeenCalled();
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
    body: JSON.stringify(body ?? {}),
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
