/**
 * After a drive.mjs run: was anything lost or counted twice? (step 5.3, RUNBOOK part 3)
 * Run from apps/web with DATABASE_URL set, once the services have caught up:
 *
 *   npx tsx scripts/load/check.ts <result.json from drive.mjs>
 *
 * - every event the driver sent is stored exactly once (the API's own answer aside: an event
 *   whose answer was lost in an outage may still have been stored, which is fine);
 * - no event has two commissions of the same kind and level (counted twice);
 * - none is still waiting (RECEIVED) or failed;
 * - the clicks the tracker answered with a click ID are all stored (clicks_stored can be higher:
 *   a click whose answer was lost is still stored).
 * Exits 1 if any of these does not hold.
 */
import { readFileSync } from 'node:fs';

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Give the result file of drive.mjs');
  const run = JSON.parse(readFileSync(file, 'utf8')) as {
    tag: string;
    sent_events: { id: string; http: number; status: string | null }[];
    clicks: { with_click_id: number };
  };
  const { prisma } = await import('../../src/lib/prisma');
  const stored = await prisma.platformEvent.findMany({
    where: { source: 'events_api', externalId: { startsWith: `${run.tag}-` } },
    select: { id: true, externalId: true, status: true },
  });
  const byId = new Map<string, number>();
  for (const e of stored) byId.set(e.externalId, (byId.get(e.externalId) ?? 0) + 1);
  const missing = run.sent_events.filter((e) => !byId.has(e.id));
  const twice = [...byId].filter(([, n]) => n > 1);
  const statuses = stored.reduce<Record<string, number>>((m, e) => {
    m[e.status] = (m[e.status] ?? 0) + 1;
    return m;
  }, {});
  const doubled = await prisma.$queryRaw<{ n: bigint }[]>`
    select count(*) n from (
      select c.event_id from commissions c join events e on e.id = c.event_id
      where e.source = 'events_api' and e.external_id like ${`${run.tag}-%`}
      group by c.event_id, c.kind, c.tier_level, c.revision having count(*) > 1) x`;
  // The run's clicks carry its tag as sub-ID s2 (a time window would miss the first seconds)
  const clicks = await prisma.click.count({ where: { s1: 'load', s2: run.tag } });
  const out = {
    tag: run.tag,
    events_sent: run.sent_events.length,
    events_stored: stored.length,
    events_missing: missing.length,
    missing_examples: missing.slice(0, 5).map((e) => `${e.id} (last answer ${e.http})`),
    events_stored_twice: twice.length,
    commissions_doubled: Number(doubled[0]?.n ?? 0),
    stored_by_status: statuses,
    clicks_with_click_id: run.clicks.with_click_id,
    clicks_stored: clicks,
  };
  console.log(JSON.stringify(out, null, 1));
  await prisma.$disconnect();
  const waiting = (statuses.RECEIVED ?? 0) + (statuses.FAILED ?? 0);
  if (
    missing.length ||
    twice.length ||
    out.commissions_doubled ||
    waiting ||
    clicks < run.clicks.with_click_id
  )
    process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
