/** The apps a partner’s browser loads (APP-1): outside scripts with their pages, tours, the chatbot. */
import { type NextRequest, NextResponse } from 'next/server';
import { clientConfig } from '@/lib/apps';
import { partnerPerson } from '@/lib/apps-person';
import { currentBrandId } from '@/lib/current-brand';
import { requireAffiliate } from '@/lib/payments';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  // Tours, help and the apps list are not partner data; the agreements screen may show them too
  const me = await requireAffiliate(request, { allowAgreementsDue: true });
  if ('response' in me) return me.response;
  const p = await partnerPerson(request, me);
  return NextResponse.json(await clientConfig(prisma, currentBrandId(request), p.person));
}
