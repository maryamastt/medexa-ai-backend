import { execSync } from 'child_process';
import { join } from 'path';
import { NestFactory } from '@nestjs/core';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { assertSecurityConfiguration } from './common/auth/security.bootstrap';

/** Dev-only: nest --watch on Windows orphans the previous listener on :PORT. */
function freeDevPort(port: number): void {
  if (process.env.NODE_ENV === 'production') return;
  execSync(`node "${join(__dirname, '..', 'scripts', 'free-port.js')}" ${port}`, {
    stdio: 'inherit',
  });
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  assertSecurityConfiguration(config);

  const prefix = config.get<string>('API_PREFIX', 'api/v1');
  if (
    process.env.NODE_ENV !== 'production' &&
    prefix !== 'api/v1' &&
    !process.env.API_PREFIX_WARNED
  ) {
    // eslint-disable-next-line no-console
    console.warn(
      `[Medexa] API_PREFIX="${prefix}" — frontend expects http://127.0.0.1:8000/api/v1. Set API_PREFIX=api/v1 in backend/.env`,
    );
    process.env.API_PREFIX_WARNED = '1';
  }
  app.setGlobalPrefix(prefix, {
    exclude: [
      { path: '/', method: RequestMethod.GET },
      { path: 'ops', method: RequestMethod.GET },
    ],
  });

  app.use((req: { url?: string }, _res: unknown, next: () => void) => {
    if (typeof req.url === 'string' && req.url.startsWith('/v1/')) {
      req.url = '/api' + req.url;
    }
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const configuredOrigins = config
    .get<string>('CORS_ALLOWED_ORIGINS', 'http://localhost:3001')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  // Local FE often uses 127.0.0.1 or Vite :5173; browsers treat those as
  // different origins from localhost:3001 → "Failed to fetch" without CORS.
  const localDevOrigins = [
    'http://localhost:3001',
    'http://127.0.0.1:3001',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ];
  const origins = Array.from(new Set([...configuredOrigins, ...localDevOrigins]));

  app.enableCors({
    origin: (
      requestOrigin: string | undefined,
      callback: (err: Error | null, allow?: boolean | string) => void,
    ) => {
      if (!requestOrigin) {
        callback(null, true);
        return;
      }
      if (origins.includes(requestOrigin)) {
        callback(null, requestOrigin);
        return;
      }
      // Dev convenience: any localhost / 127.0.0.1 port
      if (
        process.env.NODE_ENV !== 'production' &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(requestOrigin)
      ) {
        callback(null, requestOrigin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });

  const swagger = new DocumentBuilder()
    .setTitle('Medexa API')
    .setDescription(
      'AI Revenue-Cycle Automation for UAE Healthcare Providers. ' +
        'AI path: Amazon Bedrock (Claude) only — PHI must be tokenized first.',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swagger));

  app.enableShutdownHooks();

const port = config.get<number>('port') ?? config.get<number>('PORT', 8000);
  freeDevPort(port);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Medexa API listening on http://localhost:${port}/${prefix}`);
  // eslint-disable-next-line no-console
  console.log(`Swagger: http://localhost:${port}/api/docs`);
}

void bootstrap();
