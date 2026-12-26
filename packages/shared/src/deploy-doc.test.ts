/**
 * docs/DEPLOY.md names every setting the programs read (step 5.4), and the settings the CI job
 * gives the production images pass the start check (so the images start in CI). The Coolify file
 * (step 5.8) names only described settings, and each environment's file fills every required one.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startSettingProblems } from './start-settings';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Next.js's own, not settings of ours */
const NOT_SETTINGS = new Set(['NEXT_PHASE', 'NEXT_RUNTIME']);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'generated' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

function settingsRead(): Set<string> {
  const found = new Set<string>();
  const dirs = ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(ROOT, top)).map((d) => join(ROOT, top, d, 'src')),
  );
  for (const dir of dirs) {
    let files: string[];
    try {
      files = sources(dir);
    } catch {
      continue;
    }
    for (const f of files)
      for (const m of readFileSync(f, 'utf8').matchAll(/\b(?:process\.env|env)\.([A-Z][A-Z0-9_]{2,})\b/g))
        if (!NOT_SETTINGS.has(m[1])) found.add(m[1]);
  }
  return found;
}

describe('docs/DEPLOY.md', () => {
  it('names every setting the programs read', () => {
    const doc = readFileSync(join(ROOT, 'docs/DEPLOY.md'), 'utf8');
    const read = settingsRead();
    expect(read.size).toBeGreaterThan(100);
    const missing = [...read].filter((s) => !doc.includes(`\`${s}\``)).sort();
    expect(missing).toEqual([]);
  });

  it('the settings CI gives the production images pass the start check of every program', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const block = ci.split("cat <<'SETTINGS'")[1]?.split('SETTINGS\n')[0];
    expect(block).toBeTruthy();
    const env: Record<string, string> = {
      NODE_ENV: 'production',
      // Made at random by the job; any valid value here (test only)
      BETTER_AUTH_SECRET: 'x'.repeat(64),
      DATA_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32).toString('base64')}`,
      IP_HASH_SECRET: 'y'.repeat(64),
      // docker-compose.images.yml
      DATABASE_URL: 'postgresql://fb@localhost:5432/fb_images',
      SMTP_HOST: 'localhost',
      SMTP_PORT: '1025',
      TRACKER_SETTINGS_CACHE_SECONDS: '0',
      TRACKER_DEV_LANDING: '1',
      PAYOUT_CHECK_SECONDS: '20',
      TIER_SETTLEMENT_MINUTES: '1',
    };
    for (const line of (block as string).split('\n')) {
      const m = line.trim().match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
      if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
    }
    for (const s of ['web', 'tracker', 'api', 'worker'] as const)
      expect([s, startSettingProblems(s, env)]).toEqual([s, []]);
  });

  it('the Coolify file names only described settings, and staging and production fill every required one', () => {
    const compose = readFileSync(join(ROOT, 'deploy/coolify/docker-compose.yml'), 'utf8');
    const docs = ['docs/DEPLOY.md', 'docs/RUNBOOK.md']
      .map((f) => readFileSync(join(ROOT, f), 'utf8'))
      .join('\n');
    const used = [...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*)(:?[?-][^}]*)?\}/g)];
    expect(used.length).toBeGreaterThan(40);
    const undescribed = [...new Set(used.map((m) => m[1]))].filter((v) => !docs.includes(`\`${v}\``)).sort();
    expect(undescribed).toEqual([]);
    const required = [...new Set(used.filter((m) => m[2]?.startsWith(':?')).map((m) => m[1]))].sort();
    expect(required).toContain('APP_URL');
    for (const env of ['staging', 'production']) {
      const lines = readFileSync(join(ROOT, `deploy/coolify/${env}.env`), 'utf8').split('\n');
      const values = Object.fromEntries(
        lines.filter((l) => /^[A-Z]/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]),
      );
      expect([env, required.filter((v) => !values[v])]).toEqual([env, []]);
      // No secret in either file: Coolify makes them, or staff type them in
      expect(Object.keys(values).filter((k) => /PASSWORD|SECRET|KEY/.test(k))).toEqual([]);
    }
  });
});
