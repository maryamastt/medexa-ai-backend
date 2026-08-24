import { PrismaClient } from '@prisma/client';

const p = new PrismaClient();

async function main() {
  const cols = await p.$queryRawUnsafe<
    { column_name: string; is_nullable: string; column_default: string | null; data_type: string }[]
  >(
    `SELECT column_name, is_nullable, column_default, data_type
     FROM information_schema.columns
     WHERE table_name='tenant'
     ORDER BY ordinal_position`,
  );
  console.log(JSON.stringify(cols, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => p.$disconnect());
