'use client';

/** What the back office's promo code screens share (6.70): labels, formats and the API call. */
import type { CouponState } from '@fb/shared/coupons';
import { Badge } from '@/components/ui/badge';

export const STATE_LABEL: Record<
  CouponState,
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  ACTIVE: { label: 'Live', variant: 'default' },
  SCHEDULED: { label: 'Starts later', variant: 'secondary' },
  PAUSED: { label: 'Paused', variant: 'outline' },
  EXPIRED: { label: 'Ended', variant: 'outline' },
  USED_UP: { label: 'Used up', variant: 'secondary' },
};

export function StateBadge({ state }: { state: CouponState }) {
  const s = STATE_LABEL[state];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

export const discountLabel = (type: string, value: number) =>
  type === 'FIXED' ? `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : `${value}%`;

export const shortDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;

/** "1 Jan 2027 – 31 Mar 2027", "Until 31 Mar 2027", "From 1 Jan 2027" or "Always" */
export function validity(startsAt: string | null | undefined, expiresAt: string | null | undefined) {
  const s = shortDay(startsAt);
  const e = shortDay(expiresAt);
  if (s && e) return `${s} – ${e}`;
  if (e) return `Until ${e}`;
  if (s) return `From ${s}`;
  return 'No end date';
}

/** A yyyy-mm-dd value for a date field */
export const dateField = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '');
/** A date field's value as the end of that day (UTC), for an end date */
export const endOfDay = (v: string) => (v ? new Date(`${v}T23:59:59.000Z`).toISOString() : null);
export const startOfDay = (v: string) => (v ? new Date(`${v}T00:00:00.000Z`).toISOString() : null);

export const money = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    ...(init?.json !== undefined && {
      body: JSON.stringify(init.json),
      headers: { 'Content-Type': 'application/json' },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}
