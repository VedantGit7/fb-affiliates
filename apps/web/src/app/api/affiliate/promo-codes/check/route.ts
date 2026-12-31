/**
 * Whether a promo code can be asked for (6.70): GET ?code=…[&except=<request id>] answers
 * { code (as it would be stored), ok, problem }: the format, the blocked words and whether it is
 * free. Checked again when the request is sent.
 */
import { cleanCode, codeProblem } from '@fb/shared/coupons';
import { type NextRequest, NextResponse } from 'next/server';
import { brandCouponSettings, codeTaken } from '@/lib/coupons';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.promo.request' });
  if ('response' in me) return me.response;
  const code = cleanCode(request.nextUrl.searchParams.get('code')?.slice(0, 60) ?? '');
  const asked = request.nextUrl.searchParams.get('except')?.slice(0, 40) || null;
  // Only one of the partner's own requests can be left out (the one being changed)
  const except = asked
    ? ((
        await prisma.couponRequest.findFirst({
          where: { id: asked, requestedById: me.affiliate.id },
          select: { id: true },
        })
      )?.id ?? undefined)
    : undefined;
  const settings = await brandCouponSettings(me.affiliate.brandId);
  const problem = codeProblem(code, settings) ?? (await codeTaken(prisma, code, { exceptRequestId: except }));
  return NextResponse.json({ code, ok: !problem, problem });
}
