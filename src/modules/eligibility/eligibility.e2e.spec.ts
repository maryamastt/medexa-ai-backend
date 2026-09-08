import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'net';
import { AccountsService } from '../accounts/accounts.service';
import { AuditService } from '../audit/audit.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { AuthGuard } from '../../common/guards/auth.guard';
import { PermissionGuard } from '../../common/guards/permission.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { AuditInterceptor } from '../../common/interceptors/audit.interceptor';
import { CognitoJwtVerifier } from '../../infrastructure/identity/cognito.guard';
import { EligibilityController } from './eligibility.controller';
import { EligibilityError } from './eligibility.error';
import { EligibilityService } from './eligibility.service';
import { EligibilityOutcome, EligibilityProcessingStatus, NetworkStatus } from './eligibility.types';

let httpBaseUrl: string;

describe('Eligibility HTTP contract (e2e)', () => {
  let app: INestApplication;
  const auditLog = jest.fn();
  const result = eligibilityResult();
  const service = {
    status: jest.fn(() => ({ module: 'eligibility', status: 'active' })),
    run: jest.fn(async () => ({ ...result, idempotentReplay: false })),
    current: jest.fn(async (tenantId: string, visitId: string) => {
      if (tenantId !== 'tenant-a' || visitId !== 'visit-a') throw new EligibilityError('VISIT_NOT_FOUND', 'The Visit was not found.', 404);
      return result;
    }),
    history: jest.fn(async () => [result]),
    benefits: jest.fn(async () => []),
    resolve: jest.fn(async () => ({ ...result, outcome: EligibilityOutcome.ELIGIBLE })),
    bypass: jest.fn(async () => ({ id: 'bypass-1', visitId: 'visit-a', eligibilityCheckId: 'check-1', justification: 'Emergency stabilization', authorizedBy: 'user-a', bypassedAt: new Date().toISOString(), reconciledAt: null, financialDisposition: null })),
    reconcile: jest.fn(async () => ({ ...result, idempotentReplay: false })),
    reviewerInbox: jest.fn(async () => []),
    resolveReview: jest.fn(async () => ({ id: 'review-1', status: 'RESOLVED' })),
  };
  const accounts = {
    findByCognitoSub: jest.fn(async (sub: string) => {
      if (sub === 'no-permissions') return principal('tenant-a', []);
      if (sub === 'reader') return principal('tenant-a', ['eligibility:read']);
      if (sub === 'tenant-b-admin') return principal('tenant-b', ['eligibility:read', 'eligibility:run', 'eligibility:bypass']);
      if (sub === 'admin') return principal('tenant-a', ['eligibility:read', 'eligibility:run', 'eligibility:bypass']);
      return null;
    }),
  };

  const prevCognitoIssuer = process.env.COGNITO_ISSUER;

  beforeAll(async () => {
    process.env.AUTH_REQUIRED = 'true';
    delete process.env.COGNITO_ISSUER;
    const module = await Test.createTestingModule({
      controllers: [EligibilityController],
      providers: [
        { provide: EligibilityService, useValue: service },
        { provide: AccountsService, useValue: accounts },
        { provide: AuditService, useValue: { log: auditLog } },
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
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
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
    auditLog.mockClear();
    service.run.mockClear();
  });

  it('keeps missing x-user-sub at 401 with the Node error envelope', async () => {
    const response = await fetch(`${httpBaseUrl}/visits/visit-a/eligibility`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'AUTHENTICATION_REQUIRED' } });
  });

  it('returns 403 when the principal lacks the endpoint permission', async () => {
    const response = await request('/visits/visit-a/eligibility', 'POST', 'reader', {});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'PERMISSION_DENIED' } });
    expect(service.run).not.toHaveBeenCalled();
  });

  it('allows an authorized principal, preserves idempotency/scenario headers, and audits the run', async () => {
    const response = await fetch(`${httpBaseUrl}/visits/visit-a/eligibility`, {
      method: 'POST', headers: {
        'content-type': 'application/json', 'x-user-sub': 'admin',
        'idempotency-key': 'desk-1', 'x-eligibility-scenario': 'eligible',
      }, body: '{}',
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ outcome: 'ELIGIBLE', idempotentReplay: false });
    expect(service.run).toHaveBeenCalledWith('tenant-a', 'visit-a', expect.objectContaining({ id: 'user-tenant-a' }), 'eligible', 'desk-1');
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a', action: 'eligibility.run' }));
  });

  it('tenant A/B isolation returns indistinguishable NOT_FOUND', async () => {
    const response = await request('/visits/visit-a/eligibility', 'GET', 'tenant-b-admin');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: 'VISIT_NOT_FOUND', message: 'The Visit was not found.', details: [] } });
  });

  it('mounts every canonical and current reviewer compatibility endpoint', async () => {
    const calls: Array<[string, string, unknown?]> = [
      ['/visits/visit-a/eligibility', 'GET'],
      ['/visits/visit-a/eligibility/history', 'GET'],
      ['/visits/visit-a/eligibility/benefits', 'GET'],
      ['/visits/visit-a/eligibility/resolve', 'POST', { candidateId: '00000000-0000-4000-8000-000000000001', note: 'Verified' }],
      ['/visits/visit-a/eligibility/bypass', 'POST', { justification: 'Emergency stabilization' }],
      ['/visits/visit-a/eligibility/reconcile', 'POST', {}],
      ['/reviewer-inbox/eligibility', 'GET'],
      ['/reviewer-inbox/eligibility/00000000-0000-4000-8000-000000000002/resolve', 'POST', { decision: 'ACCEPT', explanation: 'Reviewer accepted' }],
    ];
    for (const [path, method, body] of calls) {
      const response = await request(path, method, 'admin', body);
      expect(response.status).toBeLessThan(300);
    }
  });

  it('validates bypass bodies and audits a valid authorized bypass', async () => {
    const invalid = await request('/visits/visit-a/eligibility/bypass', 'POST', 'admin', { justification: ' ' });
    expect(invalid.status).toBe(400);
    const valid = await request('/visits/visit-a/eligibility/bypass', 'POST', 'admin', { justification: 'Emergency stabilization' });
    expect(valid.status).toBe(201);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'eligibility.bypass', userId: 'user-tenant-a' }));
  });
});

async function request(path: string, method: string, sub: string, body?: unknown): Promise<Response> {
  return fetch(`${httpBaseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-user-sub': sub },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
}

function principal(tenantId: string, permissions: string[]) {
  return { id: `user-${tenantId}`, email: `${tenantId}@medexa.local`, tenant: { id: tenantId, name: tenantId, slug: tenantId }, role: { id: 'role-1', name: 'ADMIN' }, permissions };
}

function eligibilityResult() {
  return {
    id: 'check-1', visitId: 'visit-a', department: 'Radiology', caseId: null,
    outcome: EligibilityOutcome.ELIGIBLE, processingStatus: EligibilityProcessingStatus.COMPLETED,
    readinessScore: 100, scoreFactors: [], confidenceScore: 1, verificationMethod: 'mock:deterministic',
    payerStatedReason: null, network: NetworkStatus.UNKNOWN, coverageInForce: { from: '2026-01-01', to: '2026-12-31' },
    deductible: { amount: null, remainingAmount: null, currency: 'AED' as const }, authRequired: false,
    referralRequired: false, uncertainFields: [], explanation: 'Deterministic result', advisoryContext: {},
    checks: [], candidates: [], retry: null, fhir: { resourceType: 'CoverageEligibilityResponse' },
    requestedAt: '2026-08-24T00:00:00.000Z', completedAt: '2026-08-24T00:00:01.000Z', source: 'MOCK',
  };
}
