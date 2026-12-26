/**
 * Times each source of the daily report totals for one month (step 5.3), to find what makes a
 * rebuild slow: `npx tsx scripts/load/sources.ts 2026-11-01 2026-12-01`, PLAN=1 for the plans.
 * Last, the whole month grouped as a rebuild groups it, with WORK_MEM (default 128MB), not written.
 */
import { BASE_MEASURES } from '@fb/shared/reports';
import { allSourcesSql, sourceSql } from '@fb/stats';

async function main() {
  const { prisma } = await import('../../src/lib/prisma');
  const brand = (await prisma.brand.findFirstOrThrow({ select: { id: true } })).id;
  const [from = '2026-11-01', to = '2026-12-01'] = process.argv.slice(2);
  const r = { from, to, tz: 'UTC', brandId: brand };
  for (const s of [
    'impressions',
    'clicks',
    'signups',
    'events',
    'commissions',
    'reversals',
    'trading',
  ] as const) {
    const q = sourceSql(s, r);
    const t = Date.now();
    const plan = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM (${q.text}) x`,
      ...q.values,
    );
    console.log(`\n=== ${s} ${Date.now() - t} ms`);
    if (process.env.PLAN) console.log(plan.map((p) => p['QUERY PLAN']).join('\n'));
  }
  // The month grouped as the rebuild groups it, without writing it
  const sums = BASE_MEASURES.map((m) => `SUM("${m.column}")`).join(', ');
  const all = allSourcesSql(r);
  const mem = process.env.WORK_MEM ?? '128MB';
  const t = Date.now();
  const plan = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL work_mem = '${mem.replace(/[^0-9A-Za-z]/g, '')}'`);
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM (SELECT day, affiliate_id, ${sums} FROM (${all.text}) src
        GROUP BY day, affiliate_id, campaign_id, s1, country, product_id) g`,
        ...all.values,
      );
    },
    { timeout: 30 * 60_000 },
  );
  console.log(`\n=== grouped (work_mem ${mem}) ${Date.now() - t} ms`);
  console.log(
    plan
      .map((p) => p['QUERY PLAN'])
      .filter((l) => process.env.PLAN || /Aggregate|Disk|Batches|Execution/.test(l))
      .join('\n'),
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
