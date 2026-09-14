import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createCorsOptions } from '../../config/cors.config';
import { AddressInfo } from 'net';
import { AccountsService } from '../accounts/accounts.service';
import { PatientsController } from '../patients/patients.controller';
import { PatientsService } from '../patients/patients.service';
import { CheckInReadController } from '../encounters/check-in-read.controller';
import { CheckInReadService } from '../encounters/check-in-read.service';
import { ContinuityOfCareService } from '../encounters/services/continuity-of-care.service';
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
const TENANT_A_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_B_ID = '22222222-2222-4222-8222-222222222222';

describe('Eligibility HTTP contract (e2e)', () => {
  let app: INestApplication;
  const auditLog = jest.fn();
  const result = eligibilityResult();
  const patients = {
    lookupPatient: jest.fn(async () => ({ id: 'patient-a', fullName: 'Synthetic Patient', dateOfBirth: null })),
  };
  const checkInReads = {
    listFacilities: jest.fn(async () => [{ id: 'FAC-A', name: 'Synthetic Facility' }]),
  };
  const service = {
    status: jest.fn(() => ({ module: 'eligibility', status: 'active' })),
    run: jest.fn(async () => ({ ...result, idempotentReplay: false })),
    current: jest.fn(async (tenantId: string, visitId: string) => {
      if (tenantId !== TENANT_A_ID || visitId !== 'visit-a') throw new EligibilityError('VISIT_NOT_FOUND', 'The Visit was not found.', 404);
      return result;
    }),
    history: jest.fn(async () => [result]),
    benefits: jest.fn(async () => []),
    resolve: jest.fn(async () => ({ ...result, outcome: EligibilityOutcome.ELIGIBLE })),
    bypass: jest.fn(async () => ({
      ...result,
      outcome: EligibilityOutcome.BYPASSED,
      bypass: {
        justification: 'Emergency stabilization', authorizedBy: 'user-tenant-a',
        bypassedAt: new Date().toISOString(), reconciledAt: null, reconciledOutcome: null,
      },
    })),
    reconcile: jest.fn(async () => ({ ...result, idempotentReplay: false })),
    reviewerInbox: jest.fn(async () => []),
    resolveReview: jest.fn(async () => ({ id: 'review-1', status: 'RESOLVED' })),
  };
  const accounts = {
    findByCognitoSub: jest.fn(async (sub: string) => {
      if (sub === 'no-permissions') return principal(TENANT_A_ID, 'user-no-permissions', []);
      if (sub === 'reader') return principal(TENANT_A_ID, 'user-reader', ['eligibility:read']);
      if (sub === 'tenant-b-admin') return principal(TENANT_B_ID, 'user-tenant-b', ['eligibility:read', 'eligibility:run', 'eligibility:bypass']);
      if (sub === 'admin') return principal(TENANT_A_ID, 'user-tenant-a', ['eligibility:read', 'eligibility:run', 'eligibility:bypass']);
      return null;
    }),
  };

  const prevCognitoIssuer = process.env.COGNITO_ISSUER;

  beforeAll(async () => {
    process.env.AUTH_REQUIRED = 'true';
    delete process.env.COGNITO_ISSUER;
    const module = await Test.createTestingModule({
      controllers: [EligibilityController, PatientsController, CheckInReadController],
      providers: [
        { provide: PatientsService, useValue: patients },
        { provide: CheckInReadService, useValue: checkInReads },
        { provide: ContinuityOfCareService, useValue: {} },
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
    app.enableCors(createCorsOptions(new ConfigService({ CORS_ALLOWED_ORIGINS: 'https://medexa-fe-ast-team-ryvg.vercel.app' })));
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
    patients.lookupPatient.mockClear();
    checkInReads.listFacilities.mockClear();
    auditLog.mockClear();
    service.run.mockClear();
  });

  it('keeps missing x-user-sub at 401 with the Node error envelope', async () => {
    const response = await fetch(`${httpBaseUrl}/visits/visit-a/eligibility`);
    expect(response.status).toBe(401);
    /*
      §3.13 names the 401 code `UNAUTHENTICATED`. The previous value was
      `HttpExceptionFilter`'s own invention and appears nowhere in the
      catalogue; the filter now emits the specification codes for every status,
      so this assertion follows the contract rather than the old behaviour.
      Changed here only because the filter is shared platform code
      (`src/common/filters/`) — the eligibility logic itself is untouched.
    */
    expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('keeps a genuinely unauthorized principal at 403', async () => {
    const response = await request('/visits/visit-a/eligibility', 'POST', 'reader', {});
    expect(response.status).toBe(403);
    // §3.13: INSUFFICIENT_SCOPE — "Required scope not held by the principal".
    expect(await response.json()).toMatchObject({ error: { code: 'INSUFFICIENT_SCOPE' } });
    expect(service.run).not.toHaveBeenCalled();
  });

  it('allows an authorized principal, preserves idempotency/scenario headers, and audits the run', async () => {
    const response = await fetch(`${httpBaseUrl}/visits/visit-a/eligibility`, {
      method: 'POST', headers: {
        'content-type': 'application/json', 'x-user-sub': 'admin',
        'idempotency-key': 'desk-1', 'x-eligibility-scenario': 'eligible',
      }, body: '{}',
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      operationId: 'check-1', status: 'SUCCEEDED',
      resource: '/v1/visits/visit-a/eligibility',
      statusUrl: '/v1/visits/visit-a/eligibility',
      submittedAt: '2026-08-24T00:00:00.000Z',
    });
    expect(service.run).toHaveBeenCalledWith(
      TENANT_A_ID, 'visit-a', expect.objectContaining({ id: 'user-tenant-a' }),
      'eligible', 'desk-1', { force: false, reason: undefined },
    );
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A_ID, action: 'eligibility.run' }));
  });

  it('tenant A/B isolation returns indistinguishable NOT_FOUND', async () => {
    const response = await request('/visits/visit-a/eligibility', 'GET', 'tenant-b-admin');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: 'VISIT_NOT_FOUND', message: 'The Visit was not found.', details: [] } });
  });

  it.each([['/facilities', 'GET'], ['/patients/lookup', 'POST']])(
    'handles browser preflight before auth and keeps the actual %s read tenant-scoped', async (path, method) => {
      const origin = 'https://medexa-fe-ast-team-ryvg.vercel.app';
      const preflight = await fetch(`${httpBaseUrl}${path}`, {
        method: 'OPTIONS', headers: { origin, 'access-control-request-method': method,
          'access-control-request-headers': 'content-type,x-user-sub,x-tenant-id' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
      expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
      expect(preflight.headers.get('vary')).toContain('Origin');
      expect(await preflight.text()).toBe('');
      expect(patients.lookupPatient).not.toHaveBeenCalled();
      expect(checkInReads.listFacilities).not.toHaveBeenCalled();
      expect(service.run).not.toHaveBeenCalled();

      const response = await request(path, method, 'reader', { mrn: 'SYNTHETIC-MRN' }, { origin });
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      if (method === 'GET') {
        expect(await response.json()).toEqual([{ id: 'FAC-A', name: 'Synthetic Facility' }]);
        expect(checkInReads.listFacilities).toHaveBeenCalledWith(TENANT_A_ID, undefined);
      } else {
        expect(await response.json()).toMatchObject({ id: 'patient-a', name: { text: 'Synthetic Patient' } });
        expect(patients.lookupPatient).toHaveBeenCalledWith(expect.objectContaining({ mrn: 'SYNTHETIC-MRN' }), TENANT_A_ID);
      }
      expect(service.run).not.toHaveBeenCalled();
    },
  );

  it('loads the selected visit as canonical JSON without starting another verification', async () => {
    const origin = 'https://medexa-fe-ast-team-ryvg.vercel.app';
    const response = await request('/visits/visit-a/eligibility', 'GET', 'reader', undefined, { origin });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect(response.headers.get('etag')).toBe('"check-1"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({
      id: 'check-1', visitId: 'visit-a', department: 'Radiology',
      outcome: 'ELIGIBLE', checks: [], checkedAt: '2026-08-24T00:00:01.000Z',
    });
    expect(service.current).toHaveBeenLastCalledWith(TENANT_A_ID, 'visit-a');
    expect(service.run).not.toHaveBeenCalled();
  });

  it('does not substitute a patient ID for the selected visit or return empty success', async () => {
    const response = await request('/visits/patient-a/eligibility', 'GET', 'reader');
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'VISIT_NOT_FOUND' } });
    expect(service.run).not.toHaveBeenCalled();
  });

  it.each([
    [new EligibilityError('NOT_FOUND', 'No Eligibility result exists for this Visit.', 404), 404, 'NOT_FOUND'],
    [new EligibilityError('UPSTREAM_UNAVAILABLE', 'Service unavailable.', 503), 503, 'UPSTREAM_UNAVAILABLE'],
  ])('preserves read failures instead of returning empty success (%s)', async (error, status, code) => {
    service.current.mockRejectedValueOnce(error);
    const response = await request('/visits/visit-a/eligibility', 'GET', 'reader', undefined, {
      origin: 'https://medexa-fe-ast-team-ryvg.vercel.app',
    });
    expect(response.status).toBe(status);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://medexa-fe-ast-team-ryvg.vercel.app');
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(service.run).not.toHaveBeenCalled();
  });

  it('mounts every canonical and current reviewer compatibility endpoint', async () => {
    const calls: Array<[string, string, unknown?]> = [
      ['/visits/visit-a/eligibility', 'GET'],
      ['/visits/visit-a/eligibility/history', 'GET'],
      ['/visits/visit-a/eligibility/benefits', 'GET'],
      ['/visits/visit-a/eligibility/bypass', 'POST', {
        justification: 'Emergency stabilization', authorizedBy: 'user-tenant-a', visitType: 'EMERGENCY',
      }],
      ['/visits/visit-a/eligibility/reconcile', 'POST', {}],
      ['/reviewer-inbox/eligibility', 'GET'],
      ['/reviewer-inbox/eligibility/00000000-0000-4000-8000-000000000002/resolve', 'POST', { decision: 'ACCEPT', explanation: 'Reviewer accepted' }],
    ];
    for (const [path, method, body] of calls) {
      const response = await request(path, method, 'admin', body);
      expect(response.status).toBeLessThan(300);
    }
    const resolve = await request(
      '/visits/visit-a/eligibility/resolve',
      'POST',
      'admin',
      { candidateId: '00000000-0000-4000-8000-000000000001', note: 'Verified' },
      { 'If-Match': '"check-1"' },
    );
    expect(resolve.status).toBe(202);
  });

  it('validates bypass bodies and audits a valid authorized bypass', async () => {
    const invalid = await request('/visits/visit-a/eligibility/bypass', 'POST', 'admin', { justification: ' ' });
    expect(invalid.status).toBe(400);
    const valid = await request('/visits/visit-a/eligibility/bypass', 'POST', 'admin', {
      justification: 'Emergency stabilization', authorizedBy: 'user-tenant-a', visitType: 'EMERGENCY',
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({
      outcome: 'BYPASSED', bypass: { justification: 'Emergency stabilization' },
    });
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'eligibility.bypass', userId: 'user-tenant-a' }));
  });

  it('requires If-Match for ambiguous candidate resolution', async () => {
    const response = await request(
      '/visits/visit-a/eligibility/resolve',
      'POST',
      'admin',
      { candidateId: '00000000-0000-4000-8000-000000000001', note: 'Verified' },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('lets an authorized principal reach force-reason domain validation and audits an accepted reason', async () => {
    service.run.mockRejectedValueOnce(new EligibilityError(
      'DOMAIN_RULE_VIOLATION', 'A reason is required when force is true.',
    ));
    const invalid = await request('/visits/visit-a/eligibility', 'POST', 'admin', { force: true });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({
      error: { code: 'DOMAIN_RULE_VIOLATION' },
    });
    expect(service.run).toHaveBeenNthCalledWith(
      1,
      TENANT_A_ID,
      'visit-a',
      expect.objectContaining({ id: 'user-tenant-a' }),
      undefined,
      undefined,
      { force: true, reason: undefined },
    );

    const valid = await request('/visits/visit-a/eligibility', 'POST', 'admin', {
      force: true,
      reason: 'Manual retry after payer timeout',
    });
    expect(valid.status).toBe(202);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'eligibility.run',
      metadata: expect.objectContaining({
        force: true,
        reason: 'Manual retry after payer timeout',
      }),
    }));
  });
});

async function request(
  path: string,
  method: string,
  sub: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${httpBaseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-user-sub': sub, ...extraHeaders },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
}

function principal(tenantId: string, userId: string, permissions: string[]) {
  return {
    id: userId,
    email: `${userId}@medexa.local`,
    tenant: { id: tenantId, name: tenantId, slug: tenantId },
    // Keep authorization controlled by each fixture's explicit permissions.
    role: { id: 'role-1', name: 'ELIGIBILITY_TEST' },
    permissions,
  };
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
