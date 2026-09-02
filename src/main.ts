import { NestFactory } from '@nestjs/core';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';

async function bootstrap() {
  // eslint-disable-next-line no-console
  console.log(
    `[boot] starting node=${process.version} port=${process.env.PORT ?? 'unset'} env=${process.env.NODE_ENV ?? 'unset'}`,
  );
  const app = await NestFactory.create(AppModule, { abortOnError: false });
  const config = app.get(ConfigService);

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
  if (process.env.NODE_ENV !== 'production') {
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swagger));
  }

  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? config.get<number>('port', 3000));
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Medexa API listening on http://localhost:${port}/${prefix}`);
  // eslint-disable-next-line no-console
  console.log(`Swagger: http://localhost:${port}/api/docs`);
}

void bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[boot] fatal', err);
  process.exit(1);
});
