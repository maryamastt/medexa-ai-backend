/**
 * WP-107 — minimal synthetic ShadowComparison bootstrap for trust/demo.
 * Usage (from backend/): npx ts-node -r tsconfig-paths/register src/modules/reconciliation/scripts/bootstrap-shadow-comparisons.ts
 *
 * Requires Prisma + UUID tenant/case; no-ops with a log when env incomplete.
 */
import { randomUUID } from 'crypto';

const TENANT = process.env.BOOTSTRAP_TENANT_ID ?? process.env.NEXT_PUBLIC_TENANT_ID ?? '';
const CASE_ID = process.env.BOOTSTRAP_CASE_ID ?? '';
const COUNT = Math.min(20, Math.max(1, Number(process.env.BOOTSTRAP_SHADOW_COUNT ?? 3)));

async function main() {
  if (!TENANT || !CASE_ID) {
    console.log(
      'bootstrap-shadow-comparisons: set BOOTSTRAP_TENANT_ID and BOOTSTRAP_CASE_ID (UUIDs). Skipping.',
    );
    return;
  }

  // Dynamic import so Jest does not load Prisma at module import time
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  try {
    for (let i = 0; i < COUNT; i++) {
      const diverge = i % 2 === 1;
      await prisma.shadowComparison.create({
        data: {
          id: randomUUID(),
          tenantId: TENANT,
          caseId: CASE_ID,
          humanDecision: diverge ? 'reject' : 'accept',
          agentDecision: 'MATCHED',
          isDivergence: diverge,
          resolved: false,
          detectedAt: new Date(),
        },
      });
    }
    console.log(`Created ${COUNT} ShadowComparison row(s) for tenant=${TENANT} case=${CASE_ID}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
