/** The offers a partner may send leads to (LEAD-1), with their fields, rules and consent wording */
import { type NextRequest, NextResponse } from 'next/server';
import { partnerLanguage, partnerLeadProducts } from '@/lib/partner-leads';
import { requireAffiliate } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.leads.send' });
  if ('response' in me) return me.response;
  const lang = await partnerLanguage(me.affiliate);
  const r = await partnerLeadProducts(me.affiliate, lang);
  // The menu asks only whether there is anything to send leads to
  if (request.nextUrl.searchParams.get('brief') === '1')
    return NextResponse.json({ any: r.products.length > 0 });
  return NextResponse.json(r);
}
