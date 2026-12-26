/**
 * What the application form shows for a sub-affiliate or invite link (MT-1, BEY-6): who invites
 * the applicant, or why the link no longer works, and whether the programme is invite-only.
 * Public; limited per IP.
 */
import { type NextRequest, NextResponse } from 'next/server';
import { brandNow } from '@/lib/brand-context';
import { workInBrand } from '@/lib/current-brand';
import { limitByIp } from '@/lib/limits';
import { prisma } from '@/lib/prisma';
import { checkJoin } from '@/lib/subs';

export async function GET(request: NextRequest) {
  // The brand of the address or the person's choice (ROL-4)
  workInBrand(request);
  const limited = await limitByIp(request, 'joinCheck', 'Too many requests. Please try again later.');
  if (limited) return limited;
  const q = request.nextUrl.searchParams;
  const sub = q.get('sub')?.trim().slice(0, 64) || undefined;
  const invite = q.get('invite')?.trim().slice(0, 32) || undefined;
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { inviteOnly: true },
  });
  const join = sub || invite ? await checkJoin(brandNow(), { sub, invite }) : null;
  if (join && 'error' in join) return NextResponse.json({ inviteOnly: brand.inviteOnly, error: join.error });
  return NextResponse.json({
    inviteOnly: brand.inviteOnly,
    // Only the inviting partner's first name: the form is public and referral codes are in links
    invitedBy: join?.master?.name.trim().split(/\s+/)[0] ?? null,
    invited: !!join?.invite,
  });
}
