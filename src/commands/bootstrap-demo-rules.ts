import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { DemoRulesBootstrap } from '../modules/demo_run/demo-rules.bootstrap';

function applyRequested(args: string[]): boolean {
  const unknown = args.filter((arg) => arg !== '--apply' && arg !== '--dry-run');
  if (unknown.length) throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);
  if (args.includes('--apply') && args.includes('--dry-run')) {
    throw new Error('Choose either --dry-run or --apply');
  }
  return args.includes('--apply');
}

async function main(): Promise<void> {
  const apply = applyRequested(process.argv.slice(2));
  const prisma = new PrismaService(new ConfigService());
  try {
    if (!(await prisma.ensureConnected())) {
      throw new Error('Database connection unavailable');
    }
    const report = await new DemoRulesBootstrap(prisma).run({ apply });
    console.log(JSON.stringify(report, null, 2));
    if (!apply) {
      console.log('Dry-run only. Re-run with --apply to create missing rows.');
    }
  } finally {
    await prisma.onModuleDestroy();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Demo rules bootstrap failed: ${message}`);
    process.exitCode = 1;
  });
}

