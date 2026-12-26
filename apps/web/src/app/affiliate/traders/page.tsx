'use client';

/**
 * The partner's traders: who signed up through their links or codes, when they first bought,
 * and what they earned the partner. Replaces Refferq's hand-submitted leads (step 2.1). Above
 * them, sales that are held (a customer check or a review) or were rejected, and why (FRD-3,
 * DRM-1).
 */
import { msg } from '@fb/i18n';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Trader {
  id: string;
  platform: string;
  externalId: string;
  country: string | null;
  via: 'link' | 'promo' | 'other';
  promoCode: string | null;
  campaign: string | null;
  s1: string | null;
  signedUpAt: string;
  firstPurchaseAt: string | null;
  purchases: number;
  netSalesCents: number;
  commissionCents: number;
  /** Sales being checked before they earn (a customer check or a review) */
  inReview: number;
  /** Sales rejected in review: they never earn */
  rejected: number;
}

const sales = (tr: PageTranslate, n: number) => tr('{n, plural, one {# sale} other {# sales}}', { n });

/** Shown under the commission while sales are held for a check, or were rejected. */
function InReview({ n, rejected }: { n: number; rejected: number }) {
  const tr = useT();
  if (!n && !rejected) return null;
  return (
    <div className="text-xs font-normal text-muted-foreground" data-testid="in-review">
      {[
        n && tr('{n} being checked', { n: sales(tr, n) }),
        rejected && tr('{rejected} rejected', { rejected: sales(tr, rejected) }),
      ]
        .filter(Boolean)
        .join(' · ')}
    </div>
  );
}

interface HeldSale {
  id: string;
  state: 'checking' | 'in_review' | 'rejected';
  message: string;
  until: string | null;
  decidedAt: string | null;
  type: string;
  firstPurchase: boolean;
  occurredAt: string;
  netCents: number | null;
  product: string | null;
  trader: string | null;
}

interface HeldData {
  counts: { checking: number; in_review: number; rejected: number };
  total: number;
  page: number;
  pageSize: number;
  sales: HeldSale[];
}

const STATE: Record<HeldSale['state'], { label: string; variant: 'outline' | 'secondary' | 'destructive' }> =
  {
    checking: { label: msg('Customer check'), variant: 'outline' },
    in_review: { label: msg('In review'), variant: 'secondary' },
    rejected: { label: msg('Rejected'), variant: 'destructive' },
  };

/** Sales that earn nothing yet, or never will, with what the partner is told. Hidden when none. */
function HeldSales() {
  const tr = useT();
  const [data, setData] = useState<HeldData | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    let gone = false;
    fetch(`/api/affiliate/sale-reviews?page=${page}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error ?? tr('Could not load your held sales'));
        if (!gone) setData(body);
      })
      .catch((e) => toast.error(tr((e as Error).message)));
    return () => {
      gone = true;
    };
  }, [page]);
  // A notification links here (#held-sales); the section only exists once loaded
  const shown = !!data && data.total > 0;
  useEffect(() => {
    if (shown && window.location.hash === '#held-sales')
      document.getElementById('held-sales')?.scrollIntoView({ block: 'start' });
  }, [shown]);
  if (!data || data.total === 0) return null;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const { checking, in_review: review, rejected } = data.counts;
  return (
    <Card id="held-sales" data-testid="held-sales">
      <CardHeader>
        <CardTitle className="text-base">{tr('Held and rejected sales')}</CardTitle>
        <CardDescription>
          {tr(
            '{filter}. A held sale earns nothing and does not count toward your tier until it is approved.',
            {
              filter: [
                checking && tr('{checking} in a customer check', { checking: sales(tr, checking) }),
                review && tr('{review} in review', { review: sales(tr, review) }),
                rejected && tr('{rejected} rejected in the last 180 days', { rejected: sales(tr, rejected) }),
              ]
                .filter(Boolean)
                .join(' · '),
            },
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {data.sales.map((x) => (
            <li key={x.id} className="space-y-1 py-3 text-sm" data-testid="held-sale">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={STATE[x.state].variant}>{tr(STATE[x.state].label)}</Badge>
                <span className="font-medium">
                  {x.type === 'RESET' ? tr('Reset') : x.firstPurchase ? tr('First purchase') : tr('Purchase')}
                  {x.netCents != null && ` · ${money(x.netCents)}`}
                </span>
                {x.product && <span className="text-muted-foreground">· {x.product}</span>}
              </div>
              <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                {x.trader && <span className="font-mono [overflow-wrap:anywhere]">{x.trader}</span>}
                <span>· {day(tr, x.occurredAt)}</span>
                {x.until && <span>{tr('· Check ends {until}', { until: day(tr, x.until) })}</span>}
                {x.decidedAt && x.state === 'rejected' && (
                  <span>{tr('· Rejected {decidedAt}', { decidedAt: day(tr, x.decidedAt) })}</span>
                )}
              </div>
              <p className="[overflow-wrap:anywhere]" data-testid="held-sale-message">
                {tr(x.message)}
              </p>
            </li>
          ))}
        </ul>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 pt-2 text-sm">
            <Button
              variant="outline"
              size="icon"
              aria-label={tr('Previous held sales')}
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span>{tr('Page {page} of {pages}', { page, pages })}</span>
            <Button
              variant="outline"
              size="icon"
              aria-label={tr('Next held sales')}
              disabled={page >= pages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface Data {
  traders: Trader[];
  total: number;
  page: number;
  pageSize: number;
}

function CameFrom({ t }: { t: Trader }) {
  const tr = useT();
  if (t.via === 'promo')
    return <Badge variant="outline">{tr('Code {promoCode}', { promoCode: t.promoCode })}</Badge>;
  if (t.via === 'link')
    return (
      <span>
        {t.campaign ? tr('Campaign {campaign}', { campaign: t.campaign }) : tr('Your link')}
        {t.s1 ? ` · s1: ${t.s1}` : ''}
      </span>
    );
  return <span>{tr('Assigned')}</span>;
}

const day = (tr: PageTranslate, iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(tr.datesOr('en-GB'), {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : null;

export default function TradersPage() {
  const tr = useT();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [buyers, setBuyers] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page) });
    if (query) q.set('q', query);
    if (buyers) q.set('buyers', '1');
    try {
      const res = await fetch(`/api/affiliate/traders?${q}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? tr('Could not load your traders'));
      setData(body);
    } catch (e) {
      toast.error(tr((e as Error).message));
    }
  }, [page, query, buyers]);

  useEffect(() => {
    load();
  }, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Traders')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('Traders who signed up through your links or used your promo code, newest first.')}
        </p>
      </div>
      <HeldSales />
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end gap-3 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle className="text-base">
              {tr('Your traders{data}', { data: data ? ` (${data.total})` : '' })}
            </CardTitle>
            <CardDescription>
              {tr(
                'The trader ID is their account number on the platform. Names and emails stay with the platform.',
              )}
            </CardDescription>
          </div>
          <Input
            aria-label={tr('Trader ID')}
            placeholder={tr('Trader ID')}
            className="w-48"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button
            variant={buyers ? 'default' : 'outline'}
            aria-pressed={buyers}
            onClick={() => {
              setBuyers(!buyers);
              setPage(1);
            }}
          >
            {tr('Buyers only')}
          </Button>
        </CardHeader>
        <CardContent className="@container">
          {!data ? (
            <Skeleton className="h-32 w-full" />
          ) : data.traders.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {query || buyers
                ? tr('No traders match.')
                : tr('No traders yet. Share your link or promo code to get your first sign-up.')}
            </p>
          ) : (
            <>
              {/* Narrow: one card per trader, so the money columns are never off-screen */}
              <ul className="divide-y @2xl:hidden">
                {data.traders.map((t) => (
                  <li key={t.id} className="space-y-2 py-3 text-sm">
                    <div className="font-mono text-xs [overflow-wrap:anywhere]">{t.externalId}</div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>{t.country ?? '—'}</span>
                      <CameFrom t={t} />
                      <span>{tr('· Signed up {signedUpAt}', { signedUpAt: day(tr, t.signedUpAt) })}</span>
                    </div>
                    <dl className="grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <dt className="text-muted-foreground">{tr('Purchases')}</dt>
                        <dd className="font-medium tabular-nums">{t.purchases}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{tr('Net sales')}</dt>
                        <dd className="font-medium tabular-nums">{money(t.netSalesCents)}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{tr('Commission')}</dt>
                        <dd className="font-medium tabular-nums">
                          {money(t.commissionCents)}
                          <InReview n={t.inReview} rejected={t.rejected} />
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto @2xl:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tr('Trader')}</TableHead>
                      <TableHead>{tr('Dates')}</TableHead>
                      <TableHead className="text-right">{tr('Purchases')}</TableHead>
                      <TableHead className="whitespace-nowrap text-right">{tr('Net sales')}</TableHead>
                      <TableHead className="text-right">{tr('Commission')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.traders.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell className="min-w-[9rem] max-w-[16rem] text-sm">
                          <span className="font-mono text-xs [overflow-wrap:anywhere]">{t.externalId}</span>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <span>{t.country ?? '—'}</span>
                            <CameFrom t={t} />
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">
                          <div>{tr('Signed up {signedUpAt}', { signedUpAt: day(tr, t.signedUpAt) })}</div>
                          <div className="text-muted-foreground">
                            {t.firstPurchaseAt
                              ? tr('First purchase {firstPurchaseAt}', {
                                  firstPurchaseAt: day(tr, t.firstPurchaseAt),
                                })
                              : tr('No purchase yet')}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{t.purchases}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(t.netSalesCents)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {money(t.commissionCents)}
                          <InReview n={t.inReview} rejected={t.rejected} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
          {data && pages > 1 && (
            <div className="flex items-center justify-end gap-2 pt-4 text-sm">
              <Button
                variant="outline"
                size="icon"
                aria-label={tr('Previous page')}
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span>{tr('Page {page} of {pages}', { page, pages })}</span>
              <Button
                variant="outline"
                size="icon"
                aria-label={tr('Next page')}
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        {tr(
          'Net sales are purchases and resets minus refunds and chargebacks, in US dollars. Commission is what you earned on this trader, net of reversals.',
        )}
      </p>
    </div>
  );
}
