import { defineConfig, env } from 'prisma/config';

// Prisma 7 does not read .env files by itself. DATABASE_URL comes from the
// environment (docker compose, CI, or `node --env-file`).
export default defineConfig({
  schema: 'schema.prisma',
  migrations: { path: 'migrations' },
  datasource: { url: env('DATABASE_URL') },
});
