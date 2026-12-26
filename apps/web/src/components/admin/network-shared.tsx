'use client';

/** Shared bits of the Network screens (P4 step 4.10). */
import { Badge } from '@/components/ui/badge';

export { api } from '@/components/admin/loyalty-shared';

export interface Status {
  key: string;
  label: string;
  active: boolean;
}
export interface Field {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select';
  options?: string[];
  required: boolean;
}
export interface Totals {
  results: number;
  refused: number;
  advertiserCents: number;
  partnerCents: number;
  overrideCents: number;
  marginCents: number;
}

export const cents = (v: number | null | undefined, currency: string) =>
  v == null
    ? '—'
    : new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 2 }).format(v / 100);

export const money = (v: number | null | undefined, currency: string) =>
  v == null ? '—' : cents(Math.round(v * 100), currency);

/** A number field's value: empty is no cap */
export const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s));

export function StatusBadge({ status, statuses }: { status: string; statuses: Status[] }) {
  const s = statuses.find((x) => x.key === status);
  return <Badge variant={s?.active ? 'default' : 'secondary'}>{s?.label ?? status}</Badge>;
}

const OFFER_STYLE = { ACTIVE: 'default', PAUSED: 'secondary', ARCHIVED: 'outline' } as const;
export function OfferBadge({ status }: { status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' }) {
  return <Badge variant={OFFER_STYLE[status]}>{status.charAt(0) + status.slice(1).toLowerCase()}</Badge>;
}

export const RESULT_LABEL: Record<string, string> = {
  APPROVED: 'Booked',
  OVER_CAP: 'Over cap',
  REFUSED: 'Refused',
  REVERSED: 'Reversed',
};

export const EVENT_LABEL: Record<string, string> = {
  SIGNUP: 'Sign-up',
  PURCHASE: 'Purchase',
  RESET: 'Reset',
  CHALLENGE_PASSED: 'Stage passed',
  FUNDED: 'Funded account',
  TRADER_PAYOUT: 'Trader payout',
};

/** The money of a period: advertiser = partners + masters + margin */
export function TotalsRow({ totals, currency }: { totals: Totals; currency: string }) {
  const items = [
    ['Results', String(totals.results)],
    ['Advertisers pay', cents(totals.advertiserCents, currency)],
    ['Partners get', cents(totals.partnerCents, currency)],
    ['Masters get', cents(totals.overrideCents, currency)],
    ['Margin', cents(totals.marginCents, currency)],
    ['Not taken', String(totals.refused)],
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="network-totals">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-md border p-3">
          <div className="text-xs text-muted-foreground">{label}</div>
          <div className="text-lg font-semibold tabular-nums">{value}</div>
        </div>
      ))}
    </div>
  );
}
