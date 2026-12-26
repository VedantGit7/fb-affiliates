/**
 * Times one standings refresh of a competition (step 5.3, open item 4.86), on a TEST database:
 * `npx tsx scripts/load/standings.ts <competition id>`. It stores what it works out, as the worker does.
 */
export {};

async function main() {
  const id = process.argv[2];
  if (!id) throw new Error('Give a competition id');
  const { prisma } = await import('../../src/lib/prisma');
  const { refreshStandings } = await import('@fb/engine');
  const entries = await prisma.competitionEntry.count({ where: { competitionId: id } });
  const t = Date.now();
  const changed = await refreshStandings(prisma, id);
  console.log(JSON.stringify({ entries, seconds: (Date.now() - t) / 1000, changed }));
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
