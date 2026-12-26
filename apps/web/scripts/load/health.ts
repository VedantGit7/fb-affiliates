/**
 * Prints what System health says, as staff see it, plus the open incidents (step 5.3, RUNBOOK
 * part 3): `npx tsx scripts/load/health.ts`, ALL=1 to list the parts that are fine too.
 */
export {};

async function main() {
  const { prisma } = await import('../../src/lib/prisma');
  const { systemHealth } = await import('@fb/ops');
  const h = await systemHealth(prisma);
  console.log(`${h.at.toISOString()}  overall: ${h.status}`);
  for (const i of h.items)
    if (process.env.ALL || i.status !== 'ok') console.log(`  ${i.status.padEnd(4)} ${i.label}: ${i.summary}`);
  const open = await prisma.systemIncident.findMany({
    where: { resolvedAt: null },
    orderBy: { openedAt: 'asc' },
  });
  for (const o of open)
    console.log(
      `  incident (${o.level}) since ${o.openedAt.toISOString()}: ${o.label}: ${o.summary}${o.notifiedAt ? ' (staff told)' : ''}`,
    );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
