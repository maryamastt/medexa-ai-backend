import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';
import { Test } from '@nestjs/testing';
import { AddressInfo } from 'node:net';
import { BACKEND_ENV_SECRET_DEFAULTS } from './backend-env-secret-contract';
import { createCorsOptions } from './cors.config';

const origin = 'https://medexa-fe-ast-team-ryvg.vercel.app';
const handler = jest.fn(() => ({ data: [{ id: 'synthetic-record' }] }));

@Controller()
class CorsProbeController {
  @Get('facilities') facilities() { return handler(); }
  @Post('patients/lookup') lookup() { return handler(); }
}

describe('bootstrap CORS over isolated HTTP', () => {
  let app: INestApplication;
  let baseUrl: string;
  let allowedOrigins: string | undefined;
  const previousNodeEnv = process.env.NODE_ENV;

  beforeAll(async () => {
    process.env.NODE_ENV = 'production';
    const module = await Test.createTestingModule({ controllers: [CorsProbeController] }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    // Resolve the same bootstrap options per request so each test can exercise
    // a configuration without importing AppModule or loading the live .env.
    const config = { get: (_key: string, fallback: string) => allowedOrigins ?? fallback } as ConfigService;
    const options: CorsOptionsDelegate<unknown> = (_req, callback) => callback(null, createCorsOptions(config));
    app.enableCors(options);
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1`;
  });

  beforeEach(() => {
    handler.mockClear();
    allowedOrigins = BACKEND_ENV_SECRET_DEFAULTS.CORS_ALLOWED_ORIGINS;
  });

  afterAll(async () => {
    await app?.close();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });

  it.each([['facilities', 'GET'], ['patients/lookup', 'POST']])(
    'accepts the configured wildcard for OPTIONS /api/v1/%s without invoking handlers',
    async (path, method) => {
      const response = await fetch(`${baseUrl}/${path}`, {
        method: 'OPTIONS', headers: {
          origin,
          'access-control-request-method': method,
          'access-control-request-headers': 'authorization,content-type,x-tenant-id,x-user-sub,x-department-id,if-match,idempotency-key',
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
      expect(response.headers.get('access-control-allow-methods')).toContain(method);
      expect(response.headers.get('access-control-allow-headers')).toContain('x-tenant-id');
      expect(response.headers.get('access-control-allow-headers')).toContain('if-match');
      expect(await response.text()).toBe(''); // A successful preflight has no JSON body.
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each([['facilities', 'GET'], ['patients/lookup', 'POST']])(
    'keeps the actual %s response readable with wildcard configuration', async (path, method) => {
      const response = await fetch(`${baseUrl}/${path}`, { method, credentials: 'omit', headers: { origin } });
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
      expect(await response.json()).toEqual({ data: [{ id: 'synthetic-record' }] });
      expect(handler).toHaveBeenCalledTimes(1);
    },
  );

  it.each([origin, 'https://unapproved.example.test'])(
    'keeps wildcard plus explicit entries non-credentialed for %s', async (requestOrigin) => {
      allowedOrigins = ` ${origin}, * `;
      const response = await fetch(`${baseUrl}/facilities`, { headers: { origin: requestOrigin } });
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    },
  );

  it.each([['facilities', 'GET'], ['patients/lookup', 'POST']])(
    'allows credentialed explicit frontend preflight and JSON for %s', async (path, method) => {
      allowedOrigins = ` https://other.example.test, ${origin} `;
      const preflight = await fetch(`${baseUrl}/${path}`, {
        method: 'OPTIONS', headers: { origin, 'access-control-request-method': method,
          'access-control-request-headers': 'authorization,content-type,x-tenant-id' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
      expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
      expect(preflight.headers.get('vary')).toContain('Origin');
      expect(await preflight.text()).toBe('');
      expect(handler).not.toHaveBeenCalled();
      const response = await fetch(`${baseUrl}/${path}`, { method, credentials: 'include', headers: { origin } });
      expect(response.headers.get('access-control-allow-origin')).toBe(origin);
      expect(response.headers.get('access-control-allow-credentials')).toBe('true');
      expect(response.headers.get('vary')).toContain('Origin');
      expect(await response.json()).toEqual({ data: [{ id: 'synthetic-record' }] });
    },
  );

  it.each(['https://unapproved.example.test', `${origin}.attacker.test`, 'null'])(
    'does not grant allowlist access to %s', async (requestOrigin) => {
      allowedOrigins = `${origin},null`;
      const response = await fetch(`${baseUrl}/facilities`, { headers: { origin: requestOrigin } });
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    },
  );

  it.each([undefined, '', ' , ', origin])('does not implicitly allow production localhost with config %s', async (setting) => {
    allowedOrigins = setting;
    for (const requestOrigin of ['http://localhost:3001', 'http://127.0.0.1:5173', 'http://localhost:4321']) {
      const response = await fetch(`${baseUrl}/facilities`, { headers: { origin: requestOrigin } });
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it.each([undefined, '', ' , '])('does not turn missing/empty config %s into allow-all', async (setting) => {
    allowedOrigins = setting;
    const response = await fetch(`${baseUrl}/facilities`, { headers: { origin } });
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('allows an explicitly configured production localhost origin', async () => {
    allowedOrigins = 'http://localhost:3001';
    const response = await fetch(`${baseUrl}/facilities`, { headers: { origin: allowedOrigins } });
    expect(response.headers.get('access-control-allow-origin')).toBe(allowedOrigins);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('preserves exact allowlists and rejects a lookalike origin', async () => {
    allowedOrigins = ` https://other.example.test, ${origin} `;
    const preflight = (requestOrigin: string) => fetch(`${baseUrl}/facilities`, {
      method: 'OPTIONS', headers: { origin: requestOrigin, 'access-control-request-method': 'GET' },
    });
    expect((await preflight(origin)).status).toBe(204);
    const denied = await preflight(`${origin}.attacker.test`);
    expect(denied.status).toBe(404);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([undefined, '', origin])('preserves local development and originless behavior with config %s', async (setting) => {
    allowedOrigins = setting;
    const response = await fetch(`${baseUrl}/facilities`);
    expect(response.status).toBe(200);
    process.env.NODE_ENV = 'development';
    try {
      for (const localOrigin of ['http://localhost:3001', 'http://127.0.0.1:5173', 'http://127.0.0.1:4321']) {
        const local = await fetch(`${baseUrl}/facilities`, {
          method: 'OPTIONS', headers: { origin: localOrigin, 'access-control-request-method': 'GET' },
        });
        expect(local.status).toBe(204);
        expect(local.headers.get('access-control-allow-origin')).toBe(localOrigin);
        expect(local.headers.get('access-control-allow-credentials')).toBe('true');
      }
      const lookalike = await fetch(`${baseUrl}/facilities`, { headers: { origin: 'http://localhost.attacker.test:3001' } });
      expect(lookalike.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      process.env.NODE_ENV = 'production';
    }
  });
});
