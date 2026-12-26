/**
 * A partner's earnings by month (SPEC BEY-3), like a bank account: what they earned, what refunds
 * took back, adjustments and payments, and what was owed to them at the end of each month. Months
 * start in the reports' time zone (SET-1).
 *
 * Two things are told apart on every row:
 *   - what happened in the month: earned (by the day of the sale), taken back (by the day of the
 *     refund), adjusted and paid (by the statement's entries of the month)
 *   - where the commission earned in that month is now: on hold, released, paid
 *
 * Earned less taken back, plus adjusted, less paid, added up over every month, is what is owed
 * now. That equals the statement's balance plus the commission not on the statement yet
 * (commission enters it when a payment is approved); `check` holds both sides.
 */
import type { PrismaClient } from '@fb/db';
import { localDay } from '@fb/shared/time-zone';
import { reportTimeZone } from '@fb/stats';
import type { ExportTable } from './report-export';

export interface EarningsMonth {
  /** "2026-12" */
  month: string;
  earnedCents: number;
  takenBackCents: number;
  adjustedCents: number;
  paidCents: number;
  /** Owed at the month's end (the running month: now) */
  owedCents: number;
  /** The commission earned in this month, less refunds so far, by where it is now */
  ofMonth: { heldCents: number; releasedCents: number; paidCents: number; unpaidCents: number };
}

export interface EarningsByMonth {
  currency: string;
  timeZone: string;
  months: EarningsMonth[];
  totals: Omit<EarningsMonth, 'month'>;
  /** The statement's balance, what is not on it yet, and whether the months add up to them */
  check: { statementCents: number; notOnStatementCents: number; owedCents: number; equal: boolean };
}

const next = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

export async function earningsByMonth(
  db: PrismaClient,
  a: { affiliateId: string; brandId: string },
  now = new Date(),
): Promise<EarningsByMonth> {
  const zone = await reportTimeZone(db, a.brandId);
  const id = a.affiliateId;
  // One moment for all of it: a payment approved while this reads would otherwise count twice
  const { baseCurrency } = await db.brand.findUniqueOrThrow({
    where: { id: a.brandId },
    select: { baseCurrency: true },
  });
  const [earned, reversed, ledger, balance] = await db.$transaction(
    async (tx) => [
      await tx.$queryRaw<{ month: string; earned: bigint; held: bigint; released: bigint; paid: bigint }[]>`
        SELECT to_char(COALESCE(e.occurred_at, m.earned_at) AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text, 'YYYY-MM') AS month,
          SUM(m.amount_cents)::bigint AS earned,
          COALESCE(SUM(m.amount_cents - m.reversed_cents) FILTER (WHERE m.status = 'PENDING'), 0)::bigint AS held,
          COALESCE(SUM(m.amount_cents - m.reversed_cents) FILTER (WHERE m.status <> 'PENDING'), 0)::bigint AS released,
          COALESCE(SUM(m.amount_cents - m.reversed_cents) FILTER (WHERE m.status = 'PAID'), 0)::bigint AS paid
        FROM commissions m LEFT JOIN events e ON e.id = m.event_id
        WHERE m.affiliate_id = ${id} AND (m.event_id IS NOT NULL OR m.earned_at IS NOT NULL)
          AND m.status NOT IN ('REJECTED', 'CANCELLED')
        GROUP BY 1`,
      await tx.$queryRaw<{ month: string; cents: bigint }[]>`
        SELECT to_char(re.occurred_at AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text, 'YYYY-MM') AS month,
          SUM(x.amount_cents)::bigint AS cents
        FROM commission_reversals x
        JOIN events re ON re.id = x.event_id
        JOIN commissions m ON m.id = x.commission_id
        WHERE m.affiliate_id = ${id} AND (m.event_id IS NOT NULL OR m.earned_at IS NOT NULL)
          AND m.status NOT IN ('REJECTED', 'CANCELLED')
        GROUP BY 1`,
      // Commission entries are counted above, on the day they were earned
      await tx.$queryRaw<{ month: string; adjusted: bigint; paid: bigint }[]>`
        SELECT to_char(l.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${zone}::text, 'YYYY-MM') AS month,
          COALESCE(SUM(l.amount_base_cents) FILTER (WHERE l.type NOT IN ('PAYMENT', 'PAYMENT_CANCELLED')), 0)::bigint AS adjusted,
          COALESCE(-SUM(l.amount_base_cents) FILTER (WHERE l.type IN ('PAYMENT', 'PAYMENT_CANCELLED')), 0)::bigint AS paid
        FROM ledger_entries l LEFT JOIN commissions m ON m.id = l.commission_id
        WHERE l.affiliate_id = ${id}
          AND (m.id IS NULL OR (m.event_id IS NULL AND m.earned_at IS NULL))
        GROUP BY 1`,
      (
        await tx.$queryRaw<{ statement: bigint; waiting: bigint }[]>`
          SELECT
            (SELECT COALESCE(SUM(amount_base_cents), 0) FROM ledger_entries WHERE affiliate_id = ${id})::bigint AS statement,
            (SELECT COALESCE(SUM(amount_cents - reversed_cents), 0) FROM commissions
              WHERE affiliate_id = ${id} AND (event_id IS NOT NULL OR earned_at IS NOT NULL)
                AND status IN ('PENDING', 'READY', 'IN_APPROVAL'))::bigint AS waiting`
      )[0],
    ],
    { isolationLevel: 'RepeatableRead', timeout: 30_000 },
  );

  const rows = new Map<string, EarningsMonth>();
  const at = (month: string) => {
    let r = rows.get(month);
    if (!r) {
      r = {
        month,
        earnedCents: 0,
        takenBackCents: 0,
        adjustedCents: 0,
        paidCents: 0,
        owedCents: 0,
        ofMonth: { heldCents: 0, releasedCents: 0, paidCents: 0, unpaidCents: 0 },
      };
      rows.set(month, r);
    }
    return r;
  };
  for (const r of earned) {
    const m = at(r.month);
    m.earnedCents = Number(r.earned);
    m.ofMonth = {
      heldCents: Number(r.held),
      releasedCents: Number(r.released),
      paidCents: Number(r.paid),
      unpaidCents: Number(r.held) + Number(r.released) - Number(r.paid),
    };
  }
  for (const r of reversed) at(r.month).takenBackCents = Number(r.cents);
  for (const r of ledger) {
    at(r.month).adjustedCents = Number(r.adjusted);
    at(r.month).paidCents = Number(r.paid);
  }
  // Every month from the first to now, quiet ones too
  const current = localDay(now, zone).slice(0, 7);
  const known = [...rows.keys()].sort();
  const last = known.at(-1) && (known.at(-1) as string) > current ? (known.at(-1) as string) : current;
  for (let m = known[0] ?? current; m <= last; m = next(m)) at(m);
  const months = [...rows.values()].sort((x, y) => x.month.localeCompare(y.month));
  let owed = 0;
  const totals: EarningsByMonth['totals'] = {
    earnedCents: 0,
    takenBackCents: 0,
    adjustedCents: 0,
    paidCents: 0,
    owedCents: 0,
    ofMonth: { heldCents: 0, releasedCents: 0, paidCents: 0, unpaidCents: 0 },
  };
  for (const m of months) {
    owed += m.earnedCents - m.takenBackCents + m.adjustedCents - m.paidCents;
    m.owedCents = owed;
    for (const k of ['earnedCents', 'takenBackCents', 'adjustedCents', 'paidCents'] as const)
      totals[k] += m[k];
    for (const k of ['heldCents', 'releasedCents', 'paidCents', 'unpaidCents'] as const)
      totals.ofMonth[k] += m.ofMonth[k];
  }
  totals.owedCents = owed;
  const statementCents = Number(balance?.statement ?? 0);
  const notOnStatementCents = Number(balance?.waiting ?? 0);
  return {
    currency: baseCurrency,
    timeZone: zone,
    months,
    totals,
    check: {
      statementCents,
      notOnStatementCents,
      owedCents: owed,
      equal: owed === statementCents + notOnStatementCents,
    },
  };
}

/** The same as a table for CSV, XLSX and PDF. */
export function earningsTable(e: EarningsByMonth, partner: { name: string; code: string }): ExportTable {
  const row = (r: Omit<EarningsMonth, 'month'>) => [
    r.earnedCents,
    r.takenBackCents,
    r.adjustedCents,
    r.paidCents,
    r.owedCents,
    r.ofMonth.heldCents,
    r.ofMonth.releasedCents,
    r.ofMonth.paidCents,
    r.ofMonth.unpaidCents,
  ];
  const money = (c: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: e.currency }).format(c / 100);
  const zone = e.timeZone.replace(/_/g, ' ');
  return {
    title: `Earnings by month: ${partner.name}`,
    subtitle: `${partner.code} · ${e.currency} · months in ${zone}`,
    notes: [
      `Owed now ${money(e.check.owedCents)}: ${money(e.check.statementCents)} on the statement and ${money(e.check.notOnStatementCents)} not on it yet.`,
      'The last four columns say where the commission earned in that month is now.',
    ],
    columns: [
      { label: 'Month', kind: 'text' },
      { label: 'Earned', kind: 'money' },
      { label: 'Taken back (refunds)', kind: 'money' },
      { label: 'Adjusted', kind: 'money' },
      { label: 'Paid out', kind: 'money' },
      { label: 'Owed at month end', kind: 'money' },
      { label: 'Of it on hold', kind: 'money' },
      { label: 'Of it released', kind: 'money' },
      { label: 'Of it paid', kind: 'money' },
      { label: 'Of it still unpaid', kind: 'money' },
    ],
    rows: [...e.months].reverse().map((m) => [m.month, ...row(m)]),
    footer: ['Total', ...row(e.totals)],
  };
}
