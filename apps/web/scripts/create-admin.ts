/**
 * Creates the first staff account: a super admin, who then invites everyone else from
 * Admin → Staff & roles. The new admin gets an invitation email to choose a password and must
 * turn on two-step sign-in before using the back office.
 *
 *   pnpm --filter @fb/web create-admin --email admin@example.com --name "Jane Doe"
 *
 * In production, from the web image (bundled by scripts/build-cli.mjs):
 *
 *   node apps/web/cli/create-admin.mjs --email admin@example.com --name "Jane Doe"
 *
 * Options:
 *   --print-link  also print the invitation link here (when no mail server is set up yet)
 *   --force       create another super admin even though one exists
 *
 * Run it again for the same email to send a new invitation, while no password has been chosen.
 *
 * Needs DATABASE_URL and BETTER_AUTH_SECRET (and SMTP_* or RESEND_API_KEY to email the link).
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    'print-link': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(`create-admin: ${message}`);
  process.exit(1);
}

async function main() {
  const email = values.email?.trim().toLowerCase() ?? '';
  const name = values.name?.trim() ?? '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fail('give a valid --email');
  if (!name || name.length > 120) fail('give a --name (up to 120 characters)');
  if (values['print-link']) process.env.FB_CLI_PRINT_INVITE_LINK = '1';

  const { prisma } = await import('../src/lib/prisma');
  const { auth, STAFF_INVITE_REDIRECT } = await import('../src/lib/auth');
  const { logAuditAction } = await import('../src/lib/audit');

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, staffRole: true, accounts: { where: { providerId: 'credential' } } },
  });
  let user: { id: string };
  if (existing) {
    // A new invitation for a super admin who has not chosen a password yet
    if (existing.role !== 'ADMIN' || existing.staffRole !== 'super_admin' || existing.accounts.length)
      fail('an account with this email already exists');
    user = existing;
    console.log(`${email} exists and has not chosen a password yet: sending a new invitation.`);
  } else {
    const supers = await prisma.user.count({
      where: { role: 'ADMIN', staffRole: 'super_admin', status: 'ACTIVE' },
    });
    if (supers > 0 && !values.force)
      fail(`a super admin already exists (${supers}). Invite staff from the back office, or add --force.`);
    user = await prisma.user.create({
      data: { email, name, role: 'ADMIN', staffRole: 'super_admin', status: 'ACTIVE', emailVerified: true },
    });
    await logAuditAction({
      actorId: null,
      actorType: 'system',
      action: 'staff.created_from_command_line',
      objectType: 'user',
      objectId: user.id,
      payload: { email, staffRole: 'super_admin' },
    });
    console.log(`Created super admin ${email}.`);
  }
  await auth.api.requestPasswordReset({ body: { email, redirectTo: STAFF_INVITE_REDIRECT } });

  const sent = await prisma.emailMessage.findFirst({
    where: { userId: user.id, kind: 'staff_invite' },
    orderBy: { createdAt: 'desc' },
    select: { status: true, transport: true, error: true },
  });
  if (sent?.status === 'SENT' && sent.transport !== 'log') console.log('The invitation email was sent.');
  else if (!values['print-link'])
    console.log(
      `The invitation email was not delivered (${sent?.error ?? 'no mail server set up'}). Run the same command again with --print-link to see the link here.`,
    );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
