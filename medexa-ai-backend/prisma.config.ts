import { defineConfig } from 'prisma/config';

// Match Django settings.py default when DATABASE_URL is unset:
// postgres://medexa:medexa@localhost:5432/medexa
const databaseUrl =
  process.env.DATABASE_URL ||
  'postgresql://medexa:medexa@localhost:5432/medexa';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: databaseUrl,
  },
});
