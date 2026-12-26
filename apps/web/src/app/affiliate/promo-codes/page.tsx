'use client';

/**
 * The partner's promo codes (SPEC PRT-5): codes the team made for them, the discount, the dates
 * and limits, and how each one did: purchases, traders won, net revenue and commission.
 */
import { msg } from '@fb/i18n';
import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Code {
  id: string;
  code: string;
  description: string | null;
  discountType: string;
  discountValue: number;
  currency: string;
  maxUses: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  state: 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'SCHEDULED' | 'USED_UP';
  uses: number;
  tradersWon: number;
  netRevenueCents: number;
  commissionCents: number;
}

const STATE: Record<Code['state'], { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  ACTIVE: { label: msg('Active'), variant: 'default' },
  SCHEDULED: { label: msg('Starts later'), variant: 'outline' },
  PAUSED: { label: msg('Paused'), variant: 'secondary' },
  EXPIRED: { label: msg('Expired'), variant: 'secondary' },
  USED_UP: { label: msg('Used up'), variant: 'secondary' },
};
const date = (tr: PageTranslate, d: string | null) => (d ? new Date(d).toLocaleDateString(tr.dates) : null);

export default function PromoCodesPage() {
  const tr = useT();
  const [codes, setCodes] = useState<Code[] | null>(null);
  useEffect(() => {
    fetch('/api/affiliate/promo-codes')
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? tr('Could not load your promo codes'));
        setCodes(body.codes);
      })
      .catch((e) => toast.error(tr((e as Error).message)));
  }, []);

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Promo codes')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr('Traders who use your code at checkout are yours, even without clicking your link.')}
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Your codes')}</CardTitle>
          <CardDescription>{tr('Want a code of your own? Ask your manager.')}</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!codes ? (
            <Skeleton className="h-32 w-full" />
          ) : codes.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('You have no promo codes yet.')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('Code')}</TableHead>
                  <TableHead>{tr('Discount')}</TableHead>
                  <TableHead>{tr('Valid')}</TableHead>
                  <TableHead className="text-right">{tr('Purchases')}</TableHead>
                  <TableHead className="text-right">{tr('Traders won')}</TableHead>
                  <TableHead className="text-right">{tr('Net sales')}</TableHead>
                  <TableHead className="text-right">{tr('Commission')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {codes.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <span className="font-mono font-medium">{c.code}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1"
                          aria-label={tr('Copy {code}', { code: c.code })}
                          onClick={() => {
                            navigator.clipboard.writeText(c.code);
                            toast.success(tr('Code copied'));
                          }}
                        >
                          <Copy className="h-3 w-3" />
                        </Button>
                        <Badge variant={STATE[c.state].variant}>{tr(STATE[c.state].label)}</Badge>
                      </div>
                      {c.description && (
                        <div className="text-xs text-muted-foreground">{tr(c.description)}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      {c.discountType === 'FIXED'
                        ? tr('{round} off', { round: money(Math.round(c.discountValue * 100), c.currency) })
                        : tr('{discountValue}% off', { discountValue: c.discountValue })}
                    </TableCell>
                    <TableCell className="text-xs">
                      {date(tr, c.startsAt)
                        ? tr('From {startsAt}', { startsAt: date(tr, c.startsAt) })
                        : tr('Now')}
                      {date(tr, c.expiresAt)
                        ? tr(' to {expiresAt}', { expiresAt: date(tr, c.expiresAt) })
                        : ''}
                      {c.maxUses != null && (
                        <div className="text-muted-foreground">
                          {tr('{uses} of {maxUses} uses', { uses: c.uses, maxUses: c.maxUses })}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.uses}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.tradersWon}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.netRevenueCents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.commissionCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        {tr(
          'Revenue is net of the discount, fees and refunds, in US dollars. Commission is net of reversals.',
        )}
      </p>
    </div>
  );
}
