/**
 * Brands kept apart (ROL-4): every table of the database is either a brand's own (it has a
 * brand_id), a brand's through a parent, or the installation's. A new table that is none of these
 * fails here, so it cannot leak between brands by being forgotten.
 */
import { BRAND_TABLES, createPrismaClient, INSTALLATION, Prisma, THROUGH } from '@fb/db';
import { describe, expect, it } from 'vitest';

type Field = { name: string; kind: string; type: string };
// Building the client opens no connection; it only gives the shape of every table
const models = (
  createPrismaClient('postgresql://nobody@localhost:1/none') as unknown as {
    _runtimeDataModel: { models: Record<string, { fields: Field[] }> };
  }
)._runtimeDataModel.models;
const all = Object.values(Prisma.ModelName) as string[];
const hasBrand = (m: string) => models[m]?.fields.some((f) => f.name === 'brandId' && f.kind === 'scalar');

describe('every table belongs to a brand or to the installation', () => {
  it('reads the tables', () => expect(all.length).toBeGreaterThan(100));
  for (const m of all)
    it(m, () => {
      const kinds = [BRAND_TABLES.has(m), m in THROUGH, INSTALLATION.has(m)].filter(Boolean).length;
      expect(kinds, `${m} must be in exactly one of BRAND_TABLES, THROUGH and INSTALLATION`).toBe(1);
      // A table with a brand is filtered on it (users keep the brand they signed up in, and are shared)
      if (hasBrand(m) && m !== 'User') expect(BRAND_TABLES.has(m), `${m} has brand_id`).toBe(true);
    });

  it('every parent path ends at a brand’s table', () => {
    for (const [m, path] of Object.entries(THROUGH)) {
      let at = m;
      for (const rel of path) {
        const f = models[at]?.fields.find((x) => x.name === rel && x.kind === 'object');
        expect(f, `${at}.${rel}`).toBeTruthy();
        at = f!.type;
      }
      expect(BRAND_TABLES.has(at), `${m} → ${path.join('.')} ends at ${at}`).toBe(true);
    }
  });

  it('lists only tables that exist', () => {
    for (const m of [...INSTALLATION, ...Object.keys(THROUGH)]) expect(all, m).toContain(m);
  });
});
