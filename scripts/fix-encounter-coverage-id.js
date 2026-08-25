const { PrismaClient } = require("@prisma/client");
const p = new PrismaClient();
(async () => {
  const cols = await p.$queryRawUnsafe(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'encounter' ORDER BY 1",
  );
  console.log("COLUMNS:", cols.map((c) => c.column_name).join(", "));
  const has = cols.some((c) => c.column_name === "coverage_id");
  console.log("HAS_coverage_id:", has);
  if (!has) {
    console.log("ADDING coverage_id...");
    await p.$executeRawUnsafe(
      'ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "coverage_id" UUID',
    );
    await p.$executeRawUnsafe(
      'CREATE INDEX IF NOT EXISTS "encounter_coverage_id_idx" ON "encounter"("coverage_id")',
    );
    console.log("ADDED coverage_id");
  }
  const cols2 = await p.$queryRawUnsafe(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'encounter' ORDER BY 1",
  );
  console.log("COLUMNS_AFTER:", cols2.map((c) => c.column_name).join(", "));
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => p.$disconnect());
