'use client';

/**
 * Traders (SPEC ADM-7): everyone who signed up on the trading platform, with the partner they are
 * attributed to and how, purchases, refunds and the commission paid on them. Filters live in the
 * URL. Reassigning and entering events by hand are on the trader's page.
 */
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CountrySelect } from '@/components/country-select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Row {
  id: string;
  platform: string;
  externalId: string;
  country: string | null;
  method: string | null;
  promoCode: string | null;
  signedUpAt: string | null;
  firstPurchaseAt: string | null;
  createdAt: string;
  partner: { id: string; name: string; code: string } | null;
  click: { at: string; campaign: string | null; s1: string | null } | null;
  purchases: number;
  revenueCents: number;
  refunds: number;
  refundedCents: number;
  commissionCents: number;
}

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const date = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '—');
const METHOD: Record<string, string> = {
  COOKIE: 'Link click',
  REFERRAL_CODE: 'Referral code',
  PROMO_CODE: 'Promo code',
  MANUAL: 'Set by staff',
};
const select = 'h-9 rounded-md border bg-background px-2 text-sm';

export default function TradersPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <Traders />
    </Suspense>
  );
}

function Traders() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [data, setData] = useState<{ rows: Row[]; total: number; page: number; pageSize: number } | null>(
    null,
  );
  const [q, setQ] = useState(sp.get('q') ?? '');
  const query = sp.toString();

  useEffect(() => {
    let gone = false;
    setData(null);
    fetch(`/api/admin/traders?${query}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? 'Could not load traders');
        if (!gone) setData(body);
      })
      .catch((e) => toast.error((e as Error).message));
    return () => {
      gone = true;
    };
  }, [query]);

  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(sp.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    router.replace(`${pathname}${next.size ? `?${next}` : ''}`, { scroll: false });
  }

  // Search after a pause in typing
  useEffect(() => {
    const t = setTimeout(() => {
      if ((sp.get('q') ?? '') !== q.trim()) setParam('q', q.trim() || null);
    }, 400);
    return () => clearTimeout(t);
  }, [q]);

  const page = data?.page ?? 1;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = ['affiliateId', 'attributed', 'method', 'customer', 'country', 'from', 'to', 'q'].some(
    (k) => sp.get(k),
  );

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">Traders</h1>
        <p className="text-sm text-muted-foreground">
          Sign-ups on the trading platform, who referred them and what they bought.
        </p>
      </div>

      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[14rem] flex-1">
              <Search className="absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Trader ID or exact email"
                aria-label="Search traders"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <select
              aria-label="Partner"
              className={select}
              value={sp.get('attributed') ?? ''}
              onChange={(e) => setParam('attributed', e.target.value || null)}
            >
              <option value="">With or without a partner</option>
              <option value="yes">With a partner</option>
              <option value="none">No partner</option>
            </select>
            <select
              aria-label="How attributed"
              className={select}
              value={sp.get('method') ?? ''}
              onChange={(e) => setParam('method', e.target.value || null)}
            >
              <option value="">Any attribution</option>
              {Object.entries(METHOD).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select
              aria-label="Bought"
              className={select}
              value={sp.get('customer') ?? ''}
              onChange={(e) => setParam('customer', e.target.value || null)}
            >
              <option value="">Bought or not</option>
              <option value="yes">Bought at least once</option>
              <option value="no">Not bought yet</option>
            </select>
            <CountrySelect
              aria-label="Country"
              className="w-48"
              value={sp.get('country')}
              clearLabel="Any country"
              onChange={(c) => setParam('country', c)}
            />
            <Input
              type="date"
              aria-label="Joined from"
              className="w-40"
              value={sp.get('from') ?? ''}
              onChange={(e) => setParam('from', e.target.value || null)}
            />
            <Input
              type="date"
              aria-label="Joined to"
              className="w-40"
              value={sp.get('to') ?? ''}
              onChange={(e) => setParam('to', e.target.value || null)}
            />
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setQ('');
                  router.replace(pathname);
                }}
              >
                Clear
              </Button>
            )}
          </div>
          {sp.get('affiliateId') && (
            <CardDescription>
              One partner’s traders.{' '}
              <button type="button" className="underline" onClick={() => setParam('affiliateId', null)}>
                Show everyone’s
              </button>
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!data ? (
            <Skeleton className="h-48 w-full" />
          ) : data.rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No traders match.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Trader</TableHead>
                  <TableHead>Partner</TableHead>
                  <TableHead>How</TableHead>
                  <TableHead>Signed up</TableHead>
                  <TableHead className="text-right">Purchases</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Refunds</TableHead>
                  <TableHead className="text-right">Commission</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer"
                    onClick={() => router.push(`/admin/traders/${r.id}`)}
                  >
                    <TableCell>
                      <Link
                        href={`/admin/traders/${r.id}`}
                        className="font-mono text-xs hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {r.externalId}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {r.country ?? '—'}
                        {r.click?.campaign && ` · ${r.click.campaign}`}
                      </div>
                    </TableCell>
                    <TableCell>
                      {r.partner ? (
                        <Link
                          href={`/admin/partners/${r.partner.id}`}
                          className="hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {r.partner.name}
                          <span className="ml-1 font-mono text-xs text-muted-foreground">
                            {r.partner.code}
                          </span>
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">None</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.method ? METHOD[r.method] : '—'}
                      {r.promoCode && <div className="font-mono text-muted-foreground">{r.promoCode}</div>}
                    </TableCell>
                    <TableCell>
                      {date(r.signedUpAt ?? r.createdAt)}
                      {r.firstPurchaseAt && (
                        <Badge variant="secondary" className="ml-1">
                          Customer
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.purchases}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.revenueCents)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.refunds ? `${money(r.refundedCents)} (${r.refunds})` : '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.commissionCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {data && data.total > 0 && (
            <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
              <span>
                {data.total} trader{data.total === 1 ? '' : 's'} · page {page} of {pages}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setParam('page', String(page - 1))}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= pages}
                  onClick={() => setParam('page', String(page + 1))}
                  aria-label="Next page"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        Amounts are in the base currency, net of fees and tax. Emails are stored only as a hash: search with
        the exact address.
      </p>
    </div>
  );
}
