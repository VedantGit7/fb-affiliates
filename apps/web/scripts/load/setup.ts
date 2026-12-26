/**
 * Readies a database filled by scripts/load/fill.sql for the load test (step 5.3, RUNBOOK part 3).
 * TEST databases only. Run from apps/web, with DATABASE_URL and DATA_ENCRYPTION_KEYS set:
 *
 *   npx tsx scripts/load/setup.ts <file for the Events API connector>
 *
 * - Every load partner is made compliant (current agreements accepted, a placeholder tax form
 *   approved), as the dev seed does, so a payment run can pay them.
 * - An Events API connector "Load test" is made (or kept) with a new signing secret; its id and
 *   secret are written to the given file (keep it out of the repository) for drive.mjs to sign
 *   with. Nothing secret is printed.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('Give the file to write the connector to');
  const { prisma } = await import('../../src/lib/prisma');
  const { markCompliant } = await import('@fb/engine');
  const { encryptCredentials } = await import('@fb/ingest');

  const partners = await prisma.affiliate.findMany({
    where: { id: { startsWith: 'lda_' }, agreementAcceptances: { none: {} } },
    select: { id: true },
  });
  let done = 0;
  for (let i = 0; i < partners.length; i += 20) {
    await Promise.all(partners.slice(i, i + 20).map((p) => markCompliant(prisma, p.id)));
    done += Math.min(20, partners.length - i);
    if (done % 1000 < 20) console.log(`compliant: ${done} of ${partners.length}`);
  }

  const name = 'Load test';
  const connector =
    (await prisma.connector.findFirst({ where: { platform: 'events_api', name } })) ??
    (await prisma.connector.create({
      data: {
        platform: 'events_api',
        name,
        environment: 'SIMULATOR',
        status: 'ACTIVE',
        settings: { traderPlatform: 'match_trader' },
      },
    }));
  const secret = randomBytes(32).toString('hex');
  await prisma.connector.update({
    where: { id: connector.id },
    data: {
      status: 'ACTIVE',
      credentialsEncrypted: encryptCredentials(connector.id, { signingSecret: secret }),
    },
  });
  writeFileSync(out, JSON.stringify({ id: connector.id, secret }), { mode: 0o600 });
  console.log(`Events API connector ${connector.id} ready; its secret is in the file given.`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
