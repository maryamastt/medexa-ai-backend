const { PrismaClient } = require('@prisma/client');

async function main() {
  const prisma = new PrismaClient();
  try {
    const tenant = await prisma.tenant.findFirst({
      select: { id: true, name: true, facilityLicense: true },
    });
    console.log('tenant:', tenant);
    const count = await prisma.claimSubmission.count();
    console.log('claim_submissions:', count);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
