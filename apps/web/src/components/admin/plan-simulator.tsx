'use client';

/**
 * The commission simulator (SPEC COM-15): staff enter a sample sale and see what each partner in
 * the chain would earn under the plan in force, with running boosts and the tier reached so far
 * this period: the partner (level 0) and every master above them with their overrides (MT-2,
 * MT-3), the chain's total, and a warning when the overrides come to more than the partner's own
 * commission. Nothing is written.
 */
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner } from '@/components/admin/partner-picker';
import { CountrySelect } from '@/components/country-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

const EVENTS = [
  { value: 'SIGNUP', label: 'A sign-up' },
  { value: 'PURCHASE', label: 'A purchase' },
  { value: 'RESET', label: 'A reset' },
  { value: 'CHALLENGE_PASSED', label: 'A stage passed' },
  { value: 'FUNDED', label: 'A funded account' },
  { value: 'TRADER_PAYOUT', label: 'A trader payout' },
] as const;
const KIND: Record<string, string> = {
  CPA: 'CPA',
  REVSHARE: 'RevShare',
  MILESTONE: 'Milestone bonus',
  PAYOUT_DEDUCTION: 'Payout deduction',
  BOOST: 'Boost',
  LOYALTY: 'Loyalty: extra rate',
  CPL: 'CPL',
  CPC: 'CPC',
  ALL: 'Everything',
};
const NONE = '__none';

interface Line {
  kind: string;
  amountCents: number;
  baseCents: number;
  atTierCents?: number;
  calc: Record<string, string | number | boolean | null>;
}
interface Level {
  level: number;
  affiliate: { referralCode: string | null; name: string | null };
  plan: { id: string; name: string; version: number } | null;
  lines: Line[];
  skipped: { kind: string; reason: string }[];
  totalCents: number;
  holdDays: number;
  tier: {
    period: { key: string };
    tiers: { kpi: string; mode: string };
    value: number | null;
    level: number;
    next: { level: number; from: number; missing: number } | null;
  } | null;
}

export function PlanSimulator({
  products,
  currency,
  canFindPartners = false,
}: {
  products: { id: string; name: string; active: boolean }[];
  currency: string;
  /** Pick the partner from a searchable list (needs partner view); otherwise type a code */
  canFindPartners?: boolean;
}) {
  const [affiliate, setAffiliate] = useState('');
  const [picked, setPicked] = useState<PickedPartner | null>(null);
  const [type, setType] = useState<(typeof EVENTS)[number]['value']>('PURCHASE');
  const [amount, setAmount] = useState('500');
  const [fee, setFee] = useState('');
  const [productId, setProductId] = useState(NONE);
  const [first, setFirst] = useState(true);
  const [country, setCountry] = useState('');
  const [stage, setStage] = useState<'PHASE_1' | 'PHASE_2' | 'FUNDED'>('PHASE_1');
  const [busy, setBusy] = useState(false);
  const [chain, setChain] = useState<Level[] | null>(null);
  const [totals, setTotals] = useState<{
    totalCents: number;
    overridesCents: number;
    warning: string | null;
  } | null>(null);
  const money = (c: number) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(c / 100);

  const run = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/plans/simulate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          affiliate,
          type,
          amountCents: type === 'SIGNUP' ? 0 : Math.round(Number(amount || 0) * 100),
          feeCents: fee.trim() === '' ? null : Math.round(Number(fee) * 100),
          productId: productId === NONE ? null : productId,
          isFirstPurchase: first,
          traderCountry: country.trim() || null,
          stage: type === 'CHALLENGE_PASSED' ? stage : type === 'FUNDED' ? 'FUNDED' : null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setChain(body.chain);
      setTotals({ totalCents: body.totalCents, overridesCents: body.overridesCents, warning: body.warning });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not simulate');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Simulator</CardTitle>
        <CardDescription>
          Enter a sample sale and see what the partner would earn under the plan in force today, with running
          boosts, and what every master above them would earn in overrides. Nothing is saved.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="sim-affiliate">
              {canFindPartners ? 'Partner' : 'Partner (referral code or ID)'}
            </Label>
            {canFindPartners ? (
              <PartnerPicker
                id="sim-affiliate"
                value={picked}
                onChange={(p) => {
                  setPicked(p);
                  setAffiliate(p.id);
                }}
              />
            ) : (
              <Input id="sim-affiliate" value={affiliate} onChange={(e) => setAffiliate(e.target.value)} />
            )}
          </div>
          <div className="space-y-1">
            <Label>Event</Label>
            <Select value={type} onValueChange={(v) => setType(v as typeof type)}>
              <SelectTrigger aria-label="Simulated event">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EVENTS.map((e) => (
                  <SelectItem key={e.value} value={e.value}>
                    {e.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {type === 'CHALLENGE_PASSED' ? (
            <div className="space-y-1">
              <Label>Stage</Label>
              <Select value={stage} onValueChange={(v) => setStage(v as typeof stage)}>
                <SelectTrigger aria-label="Simulated stage">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PHASE_1">Phase 1</SelectItem>
                  <SelectItem value="PHASE_2">Phase 2</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : type === 'SIGNUP' ? null : (
            <div className="space-y-1">
              <Label htmlFor="sim-amount">
                {type === 'TRADER_PAYOUT' ? 'Payout' : 'Net sale'} ({currency})
              </Label>
              <Input
                id="sim-amount"
                type="number"
                step="0.01"
                min={0}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
          )}
          {(type === 'PURCHASE' || type === 'RESET') && (
            <>
              <div className="space-y-1">
                <Label>Product</Label>
                <Select value={productId} onValueChange={setProductId}>
                  <SelectTrigger aria-label="Simulated product">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Any product</SelectItem>
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                        {!p.active && ' (inactive)'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sim-fee">Payment fee ({currency}, optional)</Label>
                <Input
                  id="sim-fee"
                  type="number"
                  step="0.01"
                  min={0}
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                />
              </div>
            </>
          )}
          <div className="space-y-1">
            <Label htmlFor="sim-country">Trader country (optional)</Label>
            <CountrySelect
              id="sim-country"
              value={country}
              clearLabel="Not given"
              onChange={(c) => setCountry(c ?? '')}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {type === 'PURCHASE' ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={first} onCheckedChange={(v) => setFirst(v === true)} />
              The trader’s first purchase
            </label>
          ) : (
            <span />
          )}
          <Button onClick={run} disabled={busy || !affiliate.trim()}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Simulate
          </Button>
        </div>

        {chain?.map((l) => (
          <div key={l.level} className="space-y-2 rounded-md border p-3" data-testid={`sim-level-${l.level}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="font-medium">
                {l.level === 0 ? 'The partner' : `Master, level ${l.level}`}: {l.affiliate.name ?? '—'}{' '}
                <span className="text-muted-foreground">({l.affiliate.referralCode})</span>
              </div>
              <div className="text-sm text-muted-foreground">
                {l.plan
                  ? `${l.plan.name} v${l.plan.version} · held ${l.holdDays} days${l.level > 0 ? ' and until the sub’s is approved' : ''}`
                  : 'No plan'}
              </div>
            </div>
            {l.lines.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Commission</TableHead>
                      <TableHead className="text-right">Now</TableHead>
                      <TableHead className="text-right">At this period’s tier</TableHead>
                      <TableHead>How</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {l.lines.map((line) => (
                      <TableRow key={line.kind}>
                        <TableCell>
                          {l.level > 0
                            ? `Override on ${KIND[line.kind] ?? line.kind}`
                            : (KIND[line.kind] ?? line.kind)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{money(line.amountCents)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.atTierCents != null ? money(line.atTierCents) : '—'}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {line.calc.override
                            ? `${line.calc.percent}% of ${money(line.baseCents)} ${
                                line.calc.basis === 'NET_REVENUE' ? 'net revenue' : 'commission'
                              }`
                            : line.kind === 'BOOST'
                              ? String(line.calc.boosts ?? '').replace(
                                  /: (\d+)(?=;|$)/g,
                                  (_, c) => `: ${money(Number(c))}`,
                                )
                              : line.kind === 'REVSHARE'
                                ? `${line.calc.percent ?? ''}% of ${money(line.baseCents)}`
                                : line.calc.rateFrom === 'rule'
                                  ? 'product rule'
                                  : ''}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow>
                      <TableCell className="font-medium">Total</TableCell>
                      <TableCell />
                      <TableCell className="text-right font-medium tabular-nums" data-testid="sim-total">
                        {money(l.totalCents)}
                      </TableCell>
                      <TableCell />
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            )}
            {l.skipped.map((s) => (
              <div key={`${s.kind}-${s.reason}`} className="text-sm text-muted-foreground">
                {s.kind === 'ALL' ? 'Nothing' : `No ${KIND[s.kind]?.toLowerCase() ?? s.kind}`}: {s.reason}
              </div>
            ))}
            {l.tier && (
              <div className="text-sm" data-testid="sim-tier">
                Tiers ({l.tier.tiers.mode.toLowerCase()}, {l.tier.tiers.kpi}) in {l.tier.period.key}: at{' '}
                {l.tier.value ?? 0}, {l.tier.level < 0 ? 'below the first tier' : `tier ${l.tier.level + 1}`}
                {l.tier.next && `; ${+l.tier.next.missing.toFixed(4)} more for tier ${l.tier.next.level + 1}`}
                . <span className="text-muted-foreground">The tier is settled when the period ends.</span>
              </div>
            )}
          </div>
        ))}
        {chain && chain.length > 1 && totals && (
          <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm" data-testid="sim-chain-total">
            <div className="flex flex-wrap justify-between gap-2">
              <span>
                Overrides for {chain.length - 1} master{chain.length > 2 ? 's' : ''}
              </span>
              <span className="tabular-nums">{money(totals.overridesCents)}</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2 font-medium">
              <span>The whole chain</span>
              <span className="tabular-nums">{money(totals.totalCents)}</span>
            </div>
            {totals.warning && (
              <div
                className="flex items-start gap-2 text-amber-700 dark:text-amber-400"
                role="alert"
                data-testid="sim-warning"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {totals.warning}.
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
