import { defineConfig } from 'vitest/config';

// The rules are pure and tested here. The engine against the database is tested through the
// event pipeline, in @fb/ingest (tests/commissions.test.ts).
export default defineConfig({
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
