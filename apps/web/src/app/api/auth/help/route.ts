/**
 * "Having trouble signing in?" (6.71): someone who cannot get in writes their email and what
 * happens, from the sign-in page. It goes to the sign-in record, and staff get a notice with the
 * sign-in check's answer already worked out. The reply is the same whether or not the address
 * has an account, so the page never tells anyone who has one.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { limitByIp } from '@/lib/limits';
import { tellStaffOf } from '@/lib/notify';
import { tellStaffHelpAsked } from '@/lib/sign-in-alert';
import { verdictLine } from '@/lib/sign-in-check';
import { accountFor, maskEmail, recordSignIn } from '@/lib/sign-in-record';

const HELP_PROBLEMS = ['password', 'email', 'link', 'code', 'other'] as const;

const Body = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  problem: z.enum(HELP_PROBLEMS),
  message: z.string().trim().max(500).optional(),
  /** The reference the page showed with the last error, if any */
  ref: z.string().trim().max(12).optional(),
});

const PROBLEM_TEXT: Record<(typeof HELP_PROBLEMS)[number], string> = {
  password: 'My password does not work',
  email: 'I did not get an email',
  link: 'The link in the email does not work',
  code: 'The code does not work',
  other: 'Something else',
};

export async function POST(request: Request) {
  const limited = await limitByIp(request, 'signInHelp');
  if (limited) return limited;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Enter your email address' }, { status: 400 });
  const d = parsed.data;
  const { user, close } = await accountFor(d.email);
  const userId = user?.id ?? close?.userId ?? null;
  const problem = `${PROBLEM_TEXT[d.problem]}${d.message ? `: ${d.message}` : ''}`;
  const ref = await recordSignIn({
    step: 'help_request',
    outcome: 'help_asked',
    email: d.email,
    userId,
    linkedBy: user ? 'email' : close ? 'close_match' : null,
    headers: request.headers,
    detail: {
      problem: d.problem,
      message: d.message ?? null,
      lastRef: d.ref ?? null,
      ...(close && { closeMatch: close.why }),
    },
  });
  if (userId) {
    await tellStaffHelpAsked({ userId, verdict: await verdictLine(userId), problem, ref });
  } else {
    await tellStaffOf({
      permission: 'affiliates.manage',
      affiliateId: null,
      category: 'sign_in_trouble',
      kind: 'staff.sign_in_help',
      title: `Someone asks for help signing in (${maskEmail(d.email)})`,
      body: `“${problem}” · No account has this address. Ref ${ref}`.slice(0, 480),
      url: `/admin/troubleshoot?q=${ref}`,
      dedupeKey: `sign-in-help:${ref}`,
    });
  }
  return NextResponse.json({ ok: true, ref });
}
