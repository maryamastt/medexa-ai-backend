import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { EligibilityQaSeeder } from './eligibility-qa-seeder.service';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(EligibilityQaSeeder).seed(process.argv[2] ?? 'eligibility-qa');
    process.stdout.write(`Eligibility QA seed ready: ${JSON.stringify(result)}\n`);
  } finally {
    await app.close();
  }
}

void main();
