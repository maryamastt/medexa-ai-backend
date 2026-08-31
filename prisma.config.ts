import { defineConfig } from '@prisma/config';
import 'dotenv/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa',
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
