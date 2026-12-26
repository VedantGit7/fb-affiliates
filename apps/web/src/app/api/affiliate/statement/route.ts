/** The partner's own statement (SPEC FIN-10): ledger entries with the running balance; ?format=csv. */
import { type NextRequest, NextResponse } from 'next/server';
import { toCsv } from '@/lib/csv';
import { decimal, requireAffiliate, statement } from '@/lib/payments';

export async function GET(request: NextRequest) {
  const me = await requireAffiliate(request, { permission: 'portal.payouts.view' });
  if ('response' in me) return me.response;
  const sp = request.nextUrl.searchParams;
  const from = sp.get('from') ? new Date(sp.get('from') as string) : undefined;
  const to = sp.get('to') ? new Date(sp.get('to') as string) : undefined;
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime())))
    return NextResponse.json({ error: 'Invalid period' }, { status: 400 });
  const s = await statement(me.affiliate.id, { from, to });
  // Staff names and internal ids are not part of the partner's view
  const entries = s.entries.map((e) => ({
    at: e.at,
    type: e.type,
    amountCents: e.amountCents,
    balanceCents: e.balanceCents,
    note: e.note,
    order: e.commission?.order ?? null,
    cycle: e.payment?.cycle ?? null,
    reference: e.type === 'PAYMENT' ? (e.payment?.reference ?? null) : null,
  }));
  if (sp.get('format') === 'csv')
    return new NextResponse(
      toCsv(
        ['date', 'type', 'amount', 'balance', 'order', 'cycle', 'reference', 'note'],
        entries.map((e) => [
          e.at,
          e.type,
          decimal(e.amountCents),
          decimal(e.balanceCents),
          e.order ?? '',
          e.cycle ?? '',
          e.reference ?? '',
          e.note ?? '',
        ]),
      ),
      {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="statement.csv"',
          'Cache-Control': 'no-store',
        },
      },
    );
  return NextResponse.json({ openingCents: s.openingCents, closingCents: s.closingCents, entries });
}
