'use client';

/** What the portal's promo code screens share (6.70): requests, the rules, the live code check. */
import { msg } from '@fb/i18n';
import { cleanCode } from '@fb/shared/coupons';
import { useEffect, useState } from 'react';
import type { PageTranslate } from '@/components/i18n';
import { money } from '@/components/kpi';

export interface CodeRequest {
  id: string;
  code: string;
  discountType: string;
  discountValue: number;
  maxUses: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'CANCELLED';
  reason: string | null;
  createdAt: string;
}
export interface Rules {
  canRequest: boolean;
  needsApproval: boolean;
  canMakeForSubs: boolean;
  maxPercent: number;
  maxFixed: number;
  maxActive: number;
  maxDays: number;
  minLength: number;
  maxLength: number;
  held: number;
}

export const REQUEST_STATE: Record<
  CodeRequest['status'],
  { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }
> = {
  PENDING: { label: msg('Waiting for approval'), variant: 'secondary' },
  APPROVED: { label: msg('Approved'), variant: 'default' },
  DECLINED: { label: msg('Declined'), variant: 'destructive' },
  CANCELLED: { label: msg('Cancelled'), variant: 'outline' },
};
export const discountText = (tr: PageTranslate, type: string, value: number) =>
  type === 'FIXED'
    ? tr('{round} off', { round: money(Math.round(value * 100), 'USD') })
    : tr('{discountValue}% off', { discountValue: value });

/** The code typed, cleaned and checked a moment after typing stops. */
export function useCodeCheck(code: string, except?: string) {
  const [state, setState] = useState<{ code: string; ok: boolean; problem: string | null } | null>(null);
  useEffect(() => {
    const clean = cleanCode(code);
    if (!clean) return setState(null);
    let live = true;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ code: clean, ...(except && { except }) });
      fetch(`/api/affiliate/promo-codes/check?${qs}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => live && b && setState(b))
        .catch(() => {});
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [code, except]);
  return state;
}
