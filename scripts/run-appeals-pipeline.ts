/**
 * Dev-only: invoke AppealsAgent.runPipeline() without booting full AppModule (TypeORM-free).
 * Usage: npx ts-node --transpile-only scripts/run-appeals-pipeline.ts [denialCaseId]
 */
import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import configuration from '../src/config/configuration';
import { AppealsAgent } from '../src/modules/denials/services/appeals-agent';
import { DenialsService } from '../src/modules/denials/denials.service';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { BedrockGateway } from '../src/infrastructure/bedrock/bedrock.gateway';
import { TokenizationService } from '../src/infrastructure/deidentification/tokenization.service';

const DEFAULT_DENIAL_ID = 'e77e7777-7777-4777-8777-777777777701';

async function main(): Promise<void> {
  const denialCaseId = process.argv[2] || DEFAULT_DENIAL_ID;

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        load: [configuration],
      }),
    ],
    providers: [
      PrismaService,
      BedrockGateway,
      TokenizationService,
      DenialsService,
      AppealsAgent,
    ],
  }).compile();

  const prisma = moduleRef.get(PrismaService);
  await prisma.onModuleInit();

  try {
    const agent = moduleRef.get(AppealsAgent);
    const appeal = await agent.runPipeline(denialCaseId);
    const denial = await prisma.denialCase.findUnique({
      where: { id: denialCaseId },
      include: {
        appeals: { orderBy: { createdAt: 'asc' } },
        evidenceItems: true,
        assignments: true,
      },
    });

    if (!denial) {
      throw new Error(`DenialCase ${denialCaseId} not found after pipeline`);
    }

    const summary = {
      denialCaseId,
      claimId: denial.claimId,
      denialCode: denial.denialCodeId,
      category: denial.rootCause,
      status: denial.status,
      winnability: denial.winnability?.toString() ?? null,
      urgencyScore: denial.urgencyScore?.toString() ?? null,
      winnabilityScore: denial.winnabilityScore?.toString() ?? null,
      priorityRank: denial.priorityRank?.toString() ?? null,
      appealId: appeal.id,
      appealDraftLength: denial.appealDraft?.length ?? 0,
      evidenceCount: denial.evidenceItems.length,
      assignmentCount: denial.assignments.length,
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n\n`);
    process.stdout.write('--- APPEAL DRAFT ---\n');
    process.stdout.write(`${denial.appealDraft ?? '(empty)'}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
