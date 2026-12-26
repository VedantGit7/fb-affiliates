/**
 * Development seed: one super admin and two active partners, so a fresh local database can be
 * signed into. Traders, sales and commissions come from the Match-Trader simulator through the
 * connector, the way production data does. Does nothing if the database already has users.
 *
 *   pnpm db:seed
 *
 * Needs SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD and SEED_AFFILIATE_EMAIL / SEED_AFFILIATE_PASSWORD
 * (see .env.example). The second partner has no password and signs in with an email code.
 */
import { randomUUID } from 'node:crypto';

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} must be set to seed the database (see .env.example)`);
  return v;
}

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const { createCredentialUser } = await import('../src/lib/users');
  const { markCompliant } = await import('@fb/engine');

  if ((await prisma.user.count()) > 0) {
    console.log('The database already has users: nothing to seed.');
    return;
  }

  await createCredentialUser({
    email: requireEnv('SEED_ADMIN_EMAIL'),
    password: requireEnv('SEED_ADMIN_PASSWORD'),
    name: 'Admin User',
    role: 'ADMIN',
    staffRole: 'super_admin',
    status: 'ACTIVE',
  });

  const partners = [
    {
      email: requireEnv('SEED_AFFILIATE_EMAIL'),
      password: requireEnv('SEED_AFFILIATE_PASSWORD'),
      name: 'Sarah Johnson',
      code: 'SARAH-TECH',
      country: 'GB',
    },
    // No known password: signs in with an email code
    {
      email: 'david.lee@fb.test',
      password: randomUUID(),
      name: 'David Lee',
      code: 'DAVID-SALES',
      country: 'DE',
    },
  ];
  for (const p of partners) {
    const user = await createCredentialUser({
      email: p.email,
      password: p.password,
      name: p.name,
      role: 'AFFILIATE',
      status: 'ACTIVE',
    });
    const a = await prisma.affiliate.create({
      data: {
        userId: user.id,
        referralCode: p.code,
        // Active, or the tracker does not count their clicks
        status: 'ACTIVE',
        country: p.country,
        payoutDetails: {},
        approvedAt: new Date(),
        statusReason: 'Seed data',
      },
    });
    // Agreement accepted and a placeholder tax form approved, so seed partners can be paid
    await markCompliant(prisma, a.id);
  }
  console.log('Seeded one super admin and two active partners.');
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('Seeding failed:', e);
    process.exit(1);
  });
