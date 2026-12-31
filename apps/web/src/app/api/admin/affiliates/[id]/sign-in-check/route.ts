/**
 * "Why can't they sign in?" (6.71) for one person on a partner account (the owner, or a team
 * member with ?person=): the answer, what it is based on, and the sign-in record (lib/sign-in-check).
 * POST applies a fix, recorded in the audit log:
 * - send_link: a new link to choose a password (an invitation when they have none yet; otherwise
 *   a new-password link that works as long as an invitation). Earlier links stop working.
 * - two_step_off: turns their two-step sign-in off (partners only), so they can sign in with the
 *   password and turn it on again.
 * - change_email: corrects their email address (a typo when they were added). Links sent to the
 *   old address stop working; send a new one after.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { denyOutOfScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { auth, PARTNER_INVITE_REDIRECT, STAFF_RESET_REDIRECT, TEAM_INVITE_REDIRECT } from '@/lib/auth';
import { can, requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { signInCheck } from '@/lib/sign-in-check';

type Ctx = { params: Promise<{ id: string }> };

async function people(id: string) {
  const a = await prisma.affiliate.findUnique({
    where: { id },
    select: {
      userId: true,
      user: { select: { name: true, email: true } },
      members: { select: { userId: true, user: { select: { name: true, email: true } } } },
    },
  });
  if (!a) return null;
  return [
    { id: a.userId, name: a.user.name, email: a.user.email, owner: true },
    ...a.members.map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, owner: false })),
  ];
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.view');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const list = await people(id);
  if (!list) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const want = request.nextUrl.searchParams.get('person');
  const person = list.find((p) => p.id === want) ?? list[0];
  const check = await signInCheck(person.id);
  if (!check) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  return NextResponse.json({
    people: list,
    check,
    can: {
      fix: can(request, 'affiliates.manage'),
      approve: can(request, 'affiliates.approve'),
    },
  });
}

const Fix = z.object({
  action: z.enum(['send_link', 'two_step_off', 'change_email']),
  person: z.string().max(40).optional(),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254).optional(),
});

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'affiliates.manage');
  if (denied) return denied;
  const { id } = await params;
  const outside = await denyOutOfScope(request, id);
  if (outside) return outside;
  const parsed = Fix.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          'Send { action: send_link | two_step_off | change_email, person? }',
      },
      { status: 400 },
    );
  const list = await people(id);
  if (!list) return NextResponse.json({ error: 'Partner not found' }, { status: 404 });
  const person = list.find((p) => p.id === parsed.data.person) ?? list[0];
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: person.id },
    select: {
      email: true,
      status: true,
      role: true,
      twoFactorEnabled: true,
      accounts: { where: { providerId: 'credential', password: { not: null } }, select: { id: true } },
    },
  });

  if (parsed.data.action === 'send_link') {
    if (user.status !== 'ACTIVE')
      return NextResponse.json(
        { error: 'Their sign-in is not active, so a link would not work. Reactivate them first.' },
        { status: 409 },
      );
    const hasPassword = user.accounts.length > 0;
    // Only the newest link works
    await prisma.verification.deleteMany({
      where: { value: person.id, identifier: { startsWith: 'reset-password:' } },
    });
    try {
      await auth.api.requestPasswordReset({
        body: {
          email: user.email,
          redirectTo: hasPassword
            ? STAFF_RESET_REDIRECT
            : person.owner
              ? PARTNER_INVITE_REDIRECT
              : TEAM_INVITE_REDIRECT,
        },
      });
    } catch {
      return NextResponse.json(
        { error: 'The email could not be sent. Check Email services.' },
        { status: 502 },
      );
    }
    await logAuditAction({
      request,
      action: 'partner.sign_in_link_sent',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: { userId: person.id, kind: hasPassword ? 'new_password' : 'invitation' },
    });
    return NextResponse.json({ ok: true, sent: hasPassword ? 'new_password' : 'invitation' });
  }

  if (parsed.data.action === 'change_email') {
    const email = parsed.data.email;
    if (!email) return NextResponse.json({ error: 'Enter the new email address' }, { status: 400 });
    if (user.role !== 'AFFILIATE')
      return NextResponse.json({ error: 'Only a partner’s address can be changed here' }, { status: 409 });
    if (email === user.email)
      return NextResponse.json({ error: 'That is already their address' }, { status: 409 });
    if (await prisma.user.count({ where: { email } }))
      return NextResponse.json({ error: 'Another account already has this address' }, { status: 409 });
    await prisma.$transaction([
      prisma.user.update({ where: { id: person.id }, data: { email, emailVerified: false } }),
      // Links to the old address stop working
      prisma.verification.deleteMany({
        where: { value: person.id, identifier: { startsWith: 'reset-password:' } },
      }),
    ]);
    await logAuditAction({
      request,
      action: 'partner.email_changed',
      objectType: 'AFFILIATE',
      objectId: id,
      payload: { userId: person.id, from: user.email, to: email },
    });
    return NextResponse.json({ ok: true, email });
  }

  if (user.role !== 'AFFILIATE')
    return NextResponse.json(
      { error: 'Only a partner’s two-step sign-in can be turned off here' },
      { status: 409 },
    );
  if (!user.twoFactorEnabled)
    return NextResponse.json({ error: 'Two-step sign-in is already off' }, { status: 409 });
  await prisma.$transaction([
    prisma.twoFactor.deleteMany({ where: { userId: person.id } }),
    prisma.user.update({ where: { id: person.id }, data: { twoFactorEnabled: false } }),
  ]);
  await logAuditAction({
    request,
    action: 'partner.two_step_turned_off',
    objectType: 'AFFILIATE',
    objectId: id,
    payload: { userId: person.id },
  });
  return NextResponse.json({ ok: true });
}
