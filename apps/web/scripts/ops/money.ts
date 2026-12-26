/**
 * Does the money add up after a restore? (step 5.4, RUNBOOK part 4). Run from apps/web with
 * DATABASE_URL set:
 *
 *   npx tsx scripts/ops/money.ts fingerprint > before.json   on the old server, at the moment restored to
 *   npx tsx scripts/ops/money.ts check [before.json]          on the restored server
 *
 * The fingerprint is counts and sums only (commissions, the ledger, payments, events, clicks,
 * traders, report totals), per brand: no names, addresses or other personal data, so the file may
 * be kept with the restore's notes. `check` runs the nightly money check (every money movement has
 * two sides, balances, commissions and payments match the ledger, report totals match their rows)
 * for every brand, compares with the fingerprint when one is given, and ends with exit code 1 on
 * any difference.
 */
import { readFileSync } from 'node:fs';

type Row = Record<string, string | number | null>;

async function fingerprint() {
  const { prisma } = await import('../../src/lib/prisma');
  // One moment for every number
  return prisma.$transaction(
    async (tx) => {
      const q = (sql: string) =>
        tx
          .$queryRawUnsafe<Row[]>(sql)
          .then((rows) =>
            rows.map((r) =>
              Object.fromEntries(
                Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v]),
              ),
            ),
          );
      return {
        commissions: await q(`SELECT brand_id, status::text, COUNT(*) AS n, SUM(amount_cents) AS cents,
                                   SUM(reversed_cents) AS reversed
                              FROM commissions GROUP BY 1, 2 ORDER BY 1, 2`),
        ledger: await q(`SELECT brand_id, account::text, COUNT(*) AS n, SUM(amount_base_cents) AS cents
                         FROM ledger_postings GROUP BY 1, 2 ORDER BY 1, 2`),
        ledgerEntries: await q(`SELECT brand_id, COUNT(*) AS n FROM ledger_entries GROUP BY 1 ORDER BY 1`),
        payments: await q(`SELECT brand_id, status::text, COUNT(*) AS n, SUM(commission_cents) AS commission,
                                SUM(adjustment_cents) AS adjustment, SUM(fee_cents) AS fees
                           FROM payments GROUP BY 1, 2 ORDER BY 1, 2`),
        events: await q(
          `SELECT brand_id, status::text, COUNT(*) AS n FROM events GROUP BY 1, 2 ORDER BY 1, 2`,
        ),
        clicks: await q(`SELECT brand_id, COUNT(*) AS n FROM clicks GROUP BY 1 ORDER BY 1`),
        traders: await q(`SELECT brand_id, COUNT(*) AS n FROM traders GROUP BY 1 ORDER BY 1`),
        reportTotals: await q(`SELECT brand_id, COUNT(*) AS n, SUM(clicks) AS clicks FROM daily_stats
                              GROUP BY 1 ORDER BY 1`),
        partners: await q(
          `SELECT brand_id, status::text, COUNT(*) AS n FROM affiliates GROUP BY 1, 2 ORDER BY 1, 2`,
        ),
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 10 * 60_000 },
  );
}

function differences(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    const key = (r: Row) => JSON.stringify([r.brand_id, r.status ?? r.account ?? '']);
    const left = new Map((a as Row[]).map((r) => [key(r), r]));
    const right = new Map((b as Row[]).map((r) => [key(r), r]));
    const out: string[] = [];
    for (const k of new Set([...left.keys(), ...right.keys()]))
      if (JSON.stringify(left.get(k)) !== JSON.stringify(right.get(k)))
        out.push(
          `${path} ${k}: before ${JSON.stringify(left.get(k) ?? null)}, now ${JSON.stringify(right.get(k) ?? null)}`,
        );
    return out;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object')
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) =>
      differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], k),
    );
  return [`${path}: before ${JSON.stringify(a)}, now ${JSON.stringify(b)}`];
}

async function check(file?: string) {
  const { prisma } = await import('../../src/lib/prisma');
  const { runIntegrityCheck } = await import('@fb/ops');
  let bad = 0;
  // First the fingerprint: the money check below may build out-of-date report totals again
  if (file) {
    const before = JSON.parse(readFileSync(file, 'utf8'));
    const diff = differences(before, await fingerprint());
    if (diff.length) {
      bad++;
      console.log(`${diff.length} difference(s) from the fingerprint:`);
      for (const d of diff) console.log(`  ${d}`);
    } else console.log('the same counts and sums as the fingerprint');
  }
  const t0 = performance.now();
  for (const b of await prisma.brand.findMany({ select: { id: true, name: true } })) {
    const run = await runIntegrityCheck(prisma, b.id, { by: 'restore check' });
    for (const r of run.results)
      console.log(
        `${b.name}: ${r.ok ? 'ok  ' : 'DIFF'} ${r.key} (${r.checked} looked at${r.found ? `, ${r.found} different` : ''})`,
      );
    if (run.status !== 'OK') {
      bad++;
      console.log(`${b.name}: the money check says ${run.status}`);
    }
  }
  console.log(`money check: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  await prisma.$disconnect();
  process.exit(bad ? 1 : 0);
}

async function main() {
  const [what, file] = process.argv.slice(2);
  if (what === 'fingerprint') {
    console.log(JSON.stringify(await fingerprint(), null, 1));
    process.exit(0);
  }
  if (what === 'check') return check(file);
  console.error('usage: money.ts fingerprint | check [fingerprint.json]');
  process.exit(2);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
