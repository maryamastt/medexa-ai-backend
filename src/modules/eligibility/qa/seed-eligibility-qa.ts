import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { EligibilityQaSeeder } from './eligibility-qa-seeder.service';

/** CLI seed is dev-only; enable QA gates before Nest loads ConfigModule. */
function ensureQaSeedEnvironment(): void {
  const nodeEnv = (process.env.NODE_ENV ?? 'development').toLowerCase();
  if (nodeEnv === 'production') {
    throw new Error('Refusing eligibility QA seed when NODE_ENV=production');
  }
  process.env.ELIGIBILITY_QA_MODE = 'true';
  process.env.PAYER_PROVIDER = process.env.PAYER_PROVIDER ?? 'mock';
  process.env.DEPLOYMENT_ENVIRONMENT =
    process.env.DEPLOYMENT_ENVIRONMENT ?? nodeEnv ?? 'development';
}

async function main(): Promise<void> {
  ensureQaSeedEnvironment();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(EligibilityQaSeeder).seed(process.argv[2] ?? 'eligibility-qa');
    process.stdout.write(`Eligibility QA seed ready: ${JSON.stringify(result)}\n`);
  } finally {
    await app.close();
  }
}

void main();
