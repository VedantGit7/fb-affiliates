/**
 * A partner's leads (LEAD-1). GET: the leads they sent, emails and phones masked. POST: send one
 * (the public API's POST /partner/leads answers through here). The same partner_lead_id sent again
 * gives back the same lead; a refused lead says why (in English; the portal translates it).
 */
import { takeLeadOnce } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { partnerLanguage, partnerLeads } from '@/lib/partner-leads';
import { requireAffiliate } from '@/lib/payments';
import { API_KEY_ID_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.leads.send' });
  if ('response' in me) return me.response;
  const q = request.nextUrl.searchParams;
  const lang = await partnerLanguage(me.affiliate);
  return NextResponse.json(
    await partnerLeads(me.affiliate, lang, {
      offer: q.get('offer'),
      state: q.get('state'),
      page: Math.max(0, Number(q.get('page')) || 0),
    }),
  );
}

const sub = z.string().trim().max(100).optional();
const leadInput = z
  .object({
    offer_id: z.string().min(1, 'Send offer_id').max(60),
    partner_lead_id: z.string().trim().min(1).max(100).optional(),
    fields: z.record(z.string(), z.unknown()),
    consent: z
      .object({ given: z.boolean(), at: z.string().max(40), version: z.number().int() })
      .strict()
      .nullable()
      .optional(),
    language: z.string().trim().max(8).optional(),
    sub1: sub,
    sub2: sub,
    sub3: sub,
    sub4: sub,
    sub5: sub,
  })
  .strict();

export async function POST(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.leads.send' });
  if ('response' in me) return me.response;
  const parsed = leadInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return NextResponse.json(
      { error: `${i?.path.join('.') ? `${i.path.join('.')}: ` : ''}${i?.message ?? 'Not valid'}` },
      { status: 400 },
    );
  }
  const b = parsed.data;
  const subIds = Object.fromEntries(
    (['sub1', 'sub2', 'sub3', 'sub4', 'sub5'] as const).filter((k) => b[k]).map((k) => [k, b[k] as string]),
  );
  const r = await takeLeadOnce(prisma, {
    brandId: me.affiliate.brandId,
    affiliateId: me.affiliate.id,
    offerId: b.offer_id,
    apiKeyId: request.headers.get(API_KEY_ID_HEADER),
    lead: {
      partnerRef: b.partner_lead_id ?? null,
      fields: b.fields,
      consent: b.consent ?? null,
      language: b.language ?? null,
      subIds,
    },
  });
  if (!r.taken) {
    if (r.status === 404) return NextResponse.json({ error: r.message }, { status: 404 });
    return NextResponse.json(
      { error: r.message, reason: r.reason, ...(r.field && { field: r.field }), lead_id: r.leadId },
      { status: 422 },
    );
  }
  return NextResponse.json(
    { id: r.lead.id, state: r.lead.state, created_at: r.lead.createdAt, again: r.again },
    { status: r.again ? 200 : 201 },
  );
}
