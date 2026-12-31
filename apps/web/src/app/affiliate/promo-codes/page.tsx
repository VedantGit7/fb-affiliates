'use client';

/**
 * The partner's promo codes (SPEC PRT-5; 6.70): their codes (from the team, their own requests or
 * their master), the discount, dates and limits, and how each did: purchases, traders won, net
 * revenue and commission. Partners ask for a code of their own within the programme's limits; a
 * request waits for the team (or goes live at once) and can be changed or cancelled while it waits.
 */
import { msg } from '@fb/i18n';
import { cleanCode } from '@fb/shared/coupons';
import { Copy, Pencil, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import {
  type CodeRequest,
  discountText,
  REQUEST_STATE,
  type Rules,
  useCodeCheck,
} from '@/components/promo-codes-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

type State = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'SCHEDULED' | 'USED_UP';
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
  state: State;
  byMaster: string | null;
  uses: number;
  totalUses: number;
  tradersWon: number;
  netRevenueCents: number;
  commissionCents: number;
}
const STATE: Record<State, { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  ACTIVE: { label: msg('Active'), variant: 'default' },
  SCHEDULED: { label: msg('Starts later'), variant: 'outline' },
  PAUSED: { label: msg('Paused'), variant: 'secondary' },
  EXPIRED: { label: msg('Expired'), variant: 'secondary' },
  USED_UP: { label: msg('Used up'), variant: 'secondary' },
};
const date = (tr: PageTranslate, d: string | null) => (d ? new Date(d).toLocaleDateString(tr.dates) : null);

export default function PromoCodesPage() {
  const tr = useT();
  const [data, setData] = useState<{ codes: Code[]; requests: CodeRequest[]; rules: Rules } | null>(null);
  const [asking, setAsking] = useState<CodeRequest | 'new' | null>(null);

  const load = useCallback(() => {
    fetch('/api/affiliate/promo-codes')
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? tr('Could not load your promo codes'));
        setData(body);
      })
      .catch((e) => toast.error(tr((e as Error).message)));
  }, [tr]);
  useEffect(() => {
    load();
  }, [load]);

  const cancel = async (r: CodeRequest) => {
    const res = await fetch(`/api/affiliate/promo-codes/requests/${r.id}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error ?? 'Request failed'));
    toast.success(tr('Request cancelled'));
    load();
  };

  const rules = data?.rules;
  const full = rules ? rules.held >= rules.maxActive : false;
  const shown = data?.requests.filter((r) => r.status !== 'APPROVED') ?? [];

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{tr('Promo codes')}</h1>
          <p className="text-sm text-muted-foreground">
            {tr('Traders who use your code at checkout are yours, even without clicking your link.')}
          </p>
        </div>
        {rules?.canRequest && (
          <Button onClick={() => setAsking('new')} disabled={full}>
            <Plus className="mr-2 h-4 w-4" />
            {tr('Ask for a code')}
          </Button>
        )}
      </div>
      {rules?.canRequest && full && (
        <p className="text-sm text-muted-foreground">
          {tr('You have {n} codes, the most you can have at once. Ask again when one ends.', {
            n: rules.held,
          })}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Your codes')}</CardTitle>
          <CardDescription>
            {rules?.canRequest
              ? rules.needsApproval
                ? tr('Ask for a code of your own: the team checks it, usually within a working day.')
                : tr('Ask for a code of your own: within the limits it works at once.')
              : tr('Want a code of your own? Ask your manager.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!data ? (
            <Skeleton className="h-32 w-full" />
          ) : data.codes.length === 0 ? (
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
                {data.codes.map((c) => (
                  <TableRow key={c.id} data-testid={`my-code-${c.code}`}>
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
                      {c.byMaster && (
                        <div className="text-xs text-muted-foreground">
                          {tr('Made for you by {master}', { master: c.byMaster })}
                        </div>
                      )}
                      {c.description && (
                        <div className="text-xs text-muted-foreground">{tr(c.description)}</div>
                      )}
                    </TableCell>
                    <TableCell>{discountText(tr, c.discountType, c.discountValue)}</TableCell>
                    <TableCell className="text-xs">
                      {date(tr, c.startsAt)
                        ? tr('From {startsAt}', { startsAt: date(tr, c.startsAt) })
                        : tr('Now')}
                      {date(tr, c.expiresAt)
                        ? tr(' to {expiresAt}', { expiresAt: date(tr, c.expiresAt) })
                        : ''}
                      {c.maxUses != null && (
                        <div className="text-muted-foreground">
                          {tr('{uses} of {maxUses} uses', { uses: c.totalUses, maxUses: c.maxUses })}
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

      {shown.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tr('Codes you asked for')}</CardTitle>
            <CardDescription>{tr('Approved codes are listed under Your codes.')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {shown.map((r) => (
              <div
                key={r.id}
                data-testid={`my-request-${r.code}`}
                className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium">{r.code}</span>
                    <Badge variant={REQUEST_STATE[r.status].variant}>
                      {tr(REQUEST_STATE[r.status].label)}
                    </Badge>
                    <span className="text-sm">{discountText(tr, r.discountType, r.discountValue)}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {tr('Asked on {day}', { day: date(tr, r.createdAt) ?? '' })}
                    {date(tr, r.expiresAt)
                      ? ` · ${tr('Ends {day}', { day: date(tr, r.expiresAt) ?? '' })}`
                      : ''}
                  </p>
                  {r.status === 'DECLINED' && r.reason && (
                    <p className="text-sm text-destructive">
                      {tr('Reason: {reason}', { reason: tr(r.reason) })}
                    </p>
                  )}
                </div>
                {r.status === 'PENDING' && rules?.canRequest && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setAsking(r)}>
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      {tr('Change')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => cancel(r)}>
                      <X className="mr-1.5 h-3.5 w-3.5" />
                      {tr('Cancel request')}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground">
        {tr(
          'Revenue is net of the discount, fees and refunds, in US dollars. Commission is net of reversals.',
        )}
      </p>
      {asking && rules && (
        <AskDialog
          rules={rules}
          request={asking === 'new' ? null : asking}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function AskDialog({
  rules,
  request,
  onClose,
  onDone,
}: {
  rules: Rules;
  request: CodeRequest | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const tr = useT();
  const [code, setCode] = useState(request?.code ?? '');
  const [type, setType] = useState(request?.discountType ?? 'PERCENTAGE');
  const [value, setValue] = useState(
    request ? String(request.discountValue) : String(Math.min(10, rules.maxPercent)),
  );
  const [ends, setEnds] = useState(request?.expiresAt?.slice(0, 10) ?? '');
  const [maxUses, setMaxUses] = useState(request?.maxUses ? String(request.maxUses) : '');
  const [note, setNote] = useState(request?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useCodeCheck(code, request?.id);
  const max = type === 'FIXED' ? rules.maxFixed : rules.maxPercent;
  const lastDay = new Date(Date.now() + rules.maxDays * 86_400_000).toISOString().slice(0, 10);
  const tooMuch = Number(value) > max;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        request ? `/api/affiliate/promo-codes/requests/${request.id}` : '/api/affiliate/promo-codes/requests',
        {
          method: request ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            discountType: type,
            discountValue: Number(value),
            maxUses: maxUses ? Number(maxUses) : null,
            expiresAt: ends ? new Date(`${ends}T23:59:59.000Z`).toISOString() : null,
            note: note || null,
          }),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Request failed');
      toast.success(
        request
          ? tr('Request changed')
          : body.request?.status === 'APPROVED'
            ? tr('Your code {code} works now', { code: cleanCode(code) })
            : tr('Request sent: you will hear when it is decided'),
      );
      onDone();
    } catch (e) {
      setError(tr((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{request ? tr('Change your request') : tr('Ask for a promo code')}</DialogTitle>
          <DialogDescription>
            {rules.needsApproval
              ? tr('The team checks each code before it works. You hear by email when it is decided.')
              : tr('A code within the limits works at once.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ask-code">{tr('The code you want')}</Label>
            <Input
              id="ask-code"
              className="font-mono"
              value={code}
              maxLength={rules.maxLength + 5}
              placeholder="ALEX20"
              aria-describedby="ask-code-check"
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            <p id="ask-code-check" className="text-xs" aria-live="polite">
              {check ? (
                check.ok ? (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    {tr('{code} is free', { code: check.code })}
                  </span>
                ) : (
                  <span className="text-destructive">{tr(check.problem)}</span>
                )
              ) : (
                <span className="text-muted-foreground">
                  {tr('{min} to {max} letters, digits or hyphens', {
                    min: rules.minLength,
                    max: rules.maxLength,
                  })}
                </span>
              )}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ask-type">{tr('Discount')}</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="ask-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">{tr('Percentage')}</SelectItem>
                  <SelectItem value="FIXED">{tr('Fixed amount (USD)')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ask-value">{type === 'FIXED' ? tr('Amount ($)') : tr('Percent (%)')}</Label>
              <Input
                id="ask-value"
                type="number"
                min="0"
                max={max}
                value={value}
                aria-invalid={tooMuch || undefined}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
          </div>
          <p className={`text-xs ${tooMuch ? 'text-destructive' : 'text-muted-foreground'}`}>
            {type === 'FIXED'
              ? tr('At most {amount} off.', { amount: money(rules.maxFixed * 100, 'USD') })
              : tr('At most {percent}% off.', { percent: rules.maxPercent })}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ask-ends">{tr('Ends')}</Label>
              <Input
                id="ask-ends"
                type="date"
                max={lastDay}
                value={ends}
                onChange={(e) => setEnds(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {tr('At most {n} days. Empty: the longest allowed.', { n: rules.maxDays })}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ask-max">{tr('Most uses (optional)')}</Label>
              <Input
                id="ask-max"
                type="number"
                min="1"
                placeholder={tr('No limit')}
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ask-note">{tr('Where will you use it?')}</Label>
            <Textarea
              id="ask-note"
              rows={2}
              maxLength={500}
              value={note}
              placeholder={tr('e.g. my YouTube channel, a Telegram group')}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {tr('Cancel')}
          </Button>
          <Button
            onClick={send}
            disabled={busy || !code.trim() || check?.ok === false || tooMuch || !(Number(value) > 0)}
          >
            {request ? tr('Save') : tr('Send request')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
