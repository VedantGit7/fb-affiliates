/**
 * The sign-in page asks the server who is signed in right after a sign-in worked (6.71). When
 * the answer is "nobody", the browser threw the sign-in away (often an email or chat app's
 * built-in browser, or blocked cookies): the page tells the person to open the site in their
 * browser, and this line goes to the sign-in record so staff see it too.
 */
import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { limitByIp } from '@/lib/limits';
import { prisma } from '@/lib/prisma';
import { alertIfStuck } from '@/lib/sign-in-alert';
import { accountFor, newRef, recordSignIn, whereFrom } from '@/lib/sign-in-record';

const Body = z.object({ email: z.string().trim().toLowerCase().max(254) });

export async function POST(request: Request) {
  const limited = await limitByIp(request, 'browserCheck');
  if (limited) return limited;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  const ref = newRef();
  const headers = new Headers(request.headers);
  after(async () => {
    const { user } = await accountFor(parsed.data.email);
    // Only right after a sign-in that worked for this account from the same connection, so nobody
    // can add lines to someone else's record
    if (!user) return;
    const { ipPrefix } = whereFrom(headers);
    const signedIn = await prisma.signInEvent.count({
      where: {
        userId: user.id,
        outcome: { in: ['ok', 'two_step_needed'] },
        ipPrefix,
        createdAt: { gte: new Date(Date.now() - 5 * 60_000) },
      },
    });
    if (!signedIn) return;
    await recordSignIn({
      step: 'browser_check',
      outcome: 'session_not_kept',
      ref,
      headers,
      email: parsed.data.email,
      userId: user.id,
      linkedBy: 'email',
    });
    await alertIfStuck(user.id);
  });
  return NextResponse.json({ ok: true, ref });
}
