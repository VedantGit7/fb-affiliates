#!/usr/bin/env node
/**
 * Step 5.2: every package the apps ship with (production dependencies of the whole workspace) must
 * be under a permissive licence: MIT, Apache, BSD, ISC, or one as permissive (public domain,
 * MIT-0, 0BSD, Zlib, BlueOak). Copyleft (GPL, LGPL, MPL, EPL, AGPL...) fails the check.
 *
 * A licence expression is read as SPDX: "A OR B" passes when either does, "A AND B" when both do.
 * Fonts are under the SIL Open Font Licence, which covers the font files only and lets any app
 * embed them: allowed for the font packages named in FONTS, and nowhere else.
 *
 * Run: node scripts/check-licenses.mjs  (uses `pnpm licenses list --prod --json`, no network)
 */
import { execSync } from 'node:child_process';

const PERMISSIVE = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0', // caniuse-lite's data, an attribution licence
  'Unlicense',
  'Zlib',
  'Python-2.0',
]);
const FONTS = new Map([['@fontsource-variable/inter', 'OFL-1.1']]);
/**
 * Listed as production packages but in no image: reached only through Better Auth's optional
 * test-runner companion (vitest, then vite). `next build` does not trace them, and the images'
 * check (RUNBOOK part 2) looks for them. A name here must keep that true.
 */
const NOT_SHIPPED = new Map([
  ['lightningcss', 'vite (test tooling), not in any image'],
  ['lightningcss-win32-x64-msvc', 'vite (test tooling), not in any image'],
  ['lightningcss-linux-x64-gnu', 'vite (test tooling), not in any image'],
  ['lightningcss-linux-x64-musl', 'vite (test tooling), not in any image'],
  ['lightningcss-darwin-arm64', 'vite (test tooling), not in any image'],
]);

/** Whether an SPDX expression is satisfied by the licences that `ok` accepts. */
export function allowed(expression, ok) {
  const tokens = expression.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/);
  let i = 0;
  const atom = () => {
    const t = tokens[i++];
    if (t === '(') {
      const v = or();
      if (tokens[i++] !== ')') throw new Error(`unbalanced: ${expression}`);
      return v;
    }
    if (!t || /^(AND|OR|\))$/i.test(t)) throw new Error(`cannot read: ${expression}`);
    return ok(t.replace(/\+$/, ''));
  };
  const and = () => {
    let v = atom();
    while (/^and$/i.test(tokens[i] ?? '')) {
      i++;
      v = atom() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (/^or$/i.test(tokens[i] ?? '')) {
      i++;
      v = and() || v;
    }
    return v;
  };
  const v = or();
  if (i !== tokens.length) throw new Error(`cannot read: ${expression}`);
  return v;
}

const raw = execSync('pnpm licenses list --prod --json', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const byLicence = JSON.parse(raw);
const bad = [];
let count = 0;
for (const [licence, pkgs] of Object.entries(byLicence)) {
  for (const p of pkgs) {
    count++;
    const ok = (id) => PERMISSIVE.has(id) || FONTS.get(p.name) === id;
    let pass = false;
    try {
      pass = allowed(licence, ok);
    } catch {
      pass = false;
    }
    if (!pass && NOT_SHIPPED.has(p.name)) {
      console.log(`  not shipped: ${p.name} (${licence}): ${NOT_SHIPPED.get(p.name)}`);
      continue;
    }
    if (!pass) bad.push(`${p.name}@${p.versions.join(', ')}: ${licence}`);
  }
}
if (bad.length) {
  console.error(`Licences not allowed in what we ship (${bad.length}):`);
  for (const b of bad) console.error(`  ${b}`);
  console.error('Replace the package, or leave it out (pnpm-workspace.yaml), and see docs/SECURITY.md.');
  process.exit(1);
}
console.log(`Licences: all ${count} production packages are under permissive licences.`);
