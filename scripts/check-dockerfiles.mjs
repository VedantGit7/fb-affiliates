#!/usr/bin/env node
/**
 * Checks that each app's Dockerfile copies every workspace package the app needs (OPEN-ITEMS 6.15:
 * packages added to the code but not to an image only showed when the image was built).
 *
 * - The manifests (package.json) copied before `pnpm install` must cover the app and every
 *   workspace package it depends on, with their dev dependencies (pnpm installs those too). An
 *   image that runs a plain `pnpm install` (the web image) needs every workspace package.
 * - The sources copied before the build must cover the packages the app uses at run time.
 *
 * Run from the repository root: node scripts/check-dockerfiles.mjs (CI runs it in the check job).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const dirs = ['apps', 'packages'].flatMap((d) =>
  readdirSync(join(root, d), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, d, e.name, 'package.json')))
    .map((e) => `${d}/${e.name}`),
);
const pkgs = new Map(
  dirs.map((dir) => {
    const p = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    const ws = (o) => Object.keys(o ?? {}).filter((k) => k.startsWith('@fb/'));
    return [p.name, { dir, deps: ws(p.dependencies), dev: ws(p.devDependencies) }];
  }),
);

/**
 * The package and its workspace dependencies. `withDev`: also the dev dependencies of every one
 * (what `pnpm install --filter "<app>..."` needs); otherwise run-time dependencies only.
 */
function closure(name, withDev) {
  const seen = new Set();
  const walk = (n) => {
    if (seen.has(n) || !pkgs.has(n)) return;
    seen.add(n);
    const p = pkgs.get(n);
    for (const d of p.deps) walk(d);
    if (withDev) for (const d of p.dev) walk(d);
  };
  walk(name);
  return seen;
}

const problems = [];
for (const [name, p] of pkgs) {
  if (!p.dir.startsWith('apps/')) continue;
  const file = join(root, p.dir, 'Dockerfile');
  if (!existsSync(file)) continue;
  const text = readFileSync(file, 'utf8');
  const copied = new Set(
    [...text.matchAll(/^COPY\s+(?:--\S+\s+)*(\S+)/gm)].map((m) => m[1].replace(/\/$/, '')),
  );
  const fullInstall = /pnpm install --frozen-lockfile\s*$/m.test(text);
  const manifests = fullInstall ? new Set(pkgs.keys()) : closure(name, true);
  for (const n of manifests) {
    const dir = pkgs.get(n).dir;
    if (!copied.has(`${dir}/package.json`))
      problems.push(`${p.dir}/Dockerfile: no COPY of ${dir}/package.json (${n})`);
  }
  // Images that copy the whole repository (COPY . .) have every source
  if (copied.has('.')) continue;
  for (const n of closure(name, false)) {
    const dir = pkgs.get(n).dir;
    if (!copied.has(dir)) problems.push(`${p.dir}/Dockerfile: no COPY of ${dir} (${n}, used at run time)`);
  }
}

if (problems.length) {
  console.error(`Dockerfiles are missing workspace packages:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`Dockerfiles cover their workspace packages (${[...pkgs.keys()].length} packages checked).`);
