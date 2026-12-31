'use client';

/**
 * Promo codes a master makes for their sub-affiliates (6.70), on the portal's Sub-affiliates page:
 * for one sub, several, a group or all of them, from a code or a pattern ({FIRST}, {NAME}, {CODE}),
 * within the master's limits. Each sub's codes show what they brought. Hidden when the programme
 * does not allow it.
 */
import { msg } from '@fb/i18n';
import { Plus, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { type CodeRequest, discountText, REQUEST_STATE } from '@/components/promo-codes-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

type State = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'SCHEDULED' | 'USED_UP';
const STATE: Record<State, string> = {
  ACTIVE: msg('Active'),
  SCHEDULED: msg('Starts later'),
  PAUSED: msg('Paused'),
  EXPIRED: msg('Expired'),
  USED_UP: msg('Used up'),
};

interface Sub {
  id: string;
  referralCode: string;
  status: string;
  name: string | null;
  masterGroupId: string | null;
  codes: {
    id: string;
    code: string;
    discountType: string;
    discountValue: number;
    maxUses: number | null;
    expiresAt: string | null;
    state: State;
    totalUses: number;
    sales: number;
    tradersWon: number;
    netRevenueCents: number;
  }[];
}
interface Data {
  needsApproval: boolean;
  limits: {
    maxPercent: number;
    maxFixed: number;
    maxActive: number;
    maxDays: number;
    minLength: number;
    maxLength: number;
  };
  groups: { id: string; name: string; members: number }[];
  subs: Sub[];
  requests: (CodeRequest & { affiliateId: string })[];
}

export function SubCodes() {
  const tr = useT();
  const [data, setData] = useState<Data | null>(null);
  const [making, setMaking] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/affiliate/sub-codes');
    if (!res.ok) return setData(null);
    setData(await res.json());
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!data || data.subs.length === 0) return null;
  const nameOf = (id: string) => {
    const s = data.subs.find((x) => x.id === id);
    return s?.name || s?.referralCode || '';
  };
  const cancel = async (id: string) => {
    const res = await fetch(`/api/affiliate/promo-codes/requests/${id}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error ?? 'Request failed'));
    toast.success(tr('Request cancelled'));
    load();
  };
  const rows = data.subs.flatMap((s) => s.codes.map((c) => ({ sub: s, c })));

  return (
    <Card data-testid="sub-codes">
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-base">{tr('Promo codes for your sub-affiliates')}</CardTitle>
          <CardDescription>
            {data.needsApproval
              ? tr('Make codes for one sub, several or a group. The team approves each before it works.')
              : tr('Make codes for one sub, several or a group. Within your limits they work at once.')}
          </CardDescription>
        </div>
        <Button onClick={() => setMaking(true)}>
          <Plus className="mr-2 h-4 w-4" />
          {tr('Make codes')}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {tr('Your sub-affiliates have no promo codes yet.')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('Sub-affiliate')}</TableHead>
                  <TableHead>{tr('Code')}</TableHead>
                  <TableHead>{tr('Discount')}</TableHead>
                  <TableHead className="text-right">{tr('Uses')}</TableHead>
                  <TableHead className="text-right">{tr('Traders won')}</TableHead>
                  <TableHead className="text-right">{tr('Net sales')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ sub, c }) => (
                  <TableRow key={c.id}>
                    <TableCell className="text-sm">{sub.name || sub.referralCode}</TableCell>
                    <TableCell>
                      <span className="font-mono font-medium">{c.code}</span>{' '}
                      <Badge variant={c.state === 'ACTIVE' ? 'default' : 'secondary'}>
                        {tr(STATE[c.state])}
                      </Badge>
                    </TableCell>
                    <TableCell>{discountText(tr, c.discountType, c.discountValue)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.totalUses}
                      {c.maxUses ? ` / ${c.maxUses}` : ''}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.tradersWon}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(c.netRevenueCents)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {data.requests.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{tr('Codes you asked for')}</p>
            {data.requests.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{r.code}</span>
                  <span className="text-muted-foreground">
                    {tr('for {sub}', { sub: nameOf(r.affiliateId) })}
                  </span>
                  <Badge variant={REQUEST_STATE[r.status].variant}>{tr(REQUEST_STATE[r.status].label)}</Badge>
                  {r.status === 'DECLINED' && r.reason && (
                    <span className="text-destructive">
                      {tr('Reason: {reason}', { reason: tr(r.reason) })}
                    </span>
                  )}
                </div>
                {r.status === 'PENDING' && (
                  <Button size="sm" variant="ghost" onClick={() => cancel(r.id)}>
                    <X className="mr-1 h-3.5 w-3.5" />
                    {tr('Cancel request')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {making && (
        <MakeDialog
          data={data}
          onClose={() => setMaking(false)}
          onDone={() => {
            setMaking(false);
            load();
          }}
        />
      )}
    </Card>
  );
}

type Who = 'one' | 'several' | 'group' | 'all';

function MakeDialog({ data, onClose, onDone }: { data: Data; onClose: () => void; onDone: () => void }) {
  const tr = useT();
  const active = data.subs.filter((s) => s.status === 'ACTIVE');
  const [who, setWho] = useState<Who>('one');
  const [one, setOne] = useState(active[0]?.id ?? '');
  const [several, setSeveral] = useState<string[]>([]);
  const [groupId, setGroupId] = useState(data.groups[0]?.id ?? '');
  const [pattern, setPattern] = useState('{FIRST}10');
  const [type, setType] = useState('PERCENTAGE');
  const [value, setValue] = useState(String(Math.min(10, data.limits.maxPercent)));
  const [ends, setEnds] = useState('');
  const [lines, setLines] = useState<
    { subId: string; name: string | null; code: string; problem: string | null }[] | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLines(null);
  }, [who, one, several, groupId, pattern, type, value, ends]);

  const max = type === 'FIXED' ? data.limits.maxFixed : data.limits.maxPercent;
  const lastDay = new Date(Date.now() + data.limits.maxDays * 86_400_000).toISOString().slice(0, 10);
  const chosen =
    who === 'one' ? !!one : who === 'several' ? several.length > 0 : who === 'group' ? !!groupId : true;

  const run = async (preview: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/affiliate/sub-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preview,
          pattern,
          discountType: type,
          discountValue: Number(value),
          expiresAt: ends ? new Date(`${ends}T23:59:59.000Z`).toISOString() : null,
          ...(who === 'one' && { subIds: [one] }),
          ...(who === 'several' && { subIds: several }),
          ...(who === 'group' && { groupId }),
          ...(who === 'all' && { all: true }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Request failed');
      setLines(body.lines);
      if (!preview) {
        toast.success(
          data.needsApproval
            ? tr('{n, plural, one {# code sent for approval} other {# codes sent for approval}}', {
                n: body.made,
              })
            : tr('{n, plural, one {# code made} other {# codes made}}', { n: body.made }),
        );
        onDone();
      }
    } catch (e) {
      setError(tr((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const ready = lines?.filter((l) => !l.problem).length ?? 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{tr('Make promo codes for sub-affiliates')}</DialogTitle>
          <DialogDescription>
            {tr('Each code credits the sub-affiliate it is for. Check the preview, then make them.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{tr('For')}</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              className="flex-wrap justify-start"
              value={who}
              onValueChange={(v) => v && setWho(v as Who)}
              aria-label={tr('For')}
            >
              <ToggleGroupItem value="one">{tr('One sub')}</ToggleGroupItem>
              <ToggleGroupItem value="several">{tr('Several')}</ToggleGroupItem>
              {data.groups.length > 0 && <ToggleGroupItem value="group">{tr('A group')}</ToggleGroupItem>}
              <ToggleGroupItem value="all">{tr('All of them')}</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {who === 'one' && (
            <Select value={one} onValueChange={setOne}>
              <SelectTrigger aria-label={tr('Sub-affiliate')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {active.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name || s.referralCode}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {who === 'several' && (
            <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-md border p-2">
              {active.map((s) => (
                <div key={s.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`sc-${s.id}`}
                    checked={several.includes(s.id)}
                    onCheckedChange={(v) =>
                      setSeveral((list) => (v === true ? [...list, s.id] : list.filter((x) => x !== s.id)))
                    }
                  />
                  <Label htmlFor={`sc-${s.id}`} className="font-normal">
                    {s.name || s.referralCode}
                  </Label>
                </div>
              ))}
            </div>
          )}
          {who === 'group' && (
            <Select value={groupId} onValueChange={setGroupId}>
              <SelectTrigger aria-label={tr('Group')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.groups.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {tr('{name} ({n})', { name: g.name, n: g.members })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="sc-pattern">{who === 'one' ? tr('Code or pattern') : tr('Pattern')}</Label>
            <Input
              id="sc-pattern"
              className="font-mono"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {tr('{FIRST} is their first name, {NAME} their whole name, {CODE} their referral code.', {
                FIRST: '{FIRST}',
                NAME: '{NAME}',
                CODE: '{CODE}',
              })}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sc-type">{tr('Discount')}</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger id="sc-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PERCENTAGE">%</SelectItem>
                  <SelectItem value="FIXED">$</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sc-value">{tr('Amount')}</Label>
              <Input
                id="sc-value"
                type="number"
                min="0"
                max={max}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </div>
            <div className="col-span-2 space-y-1.5 sm:col-span-1">
              <Label htmlFor="sc-ends">{tr('Ends')}</Label>
              <Input
                id="sc-ends"
                type="date"
                max={lastDay}
                value={ends}
                onChange={(e) => setEnds(e.target.value)}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {type === 'FIXED'
              ? tr('At most {amount} off.', { amount: money(data.limits.maxFixed * 100, 'USD') })
              : tr('At most {percent}% off.', { percent: data.limits.maxPercent })}{' '}
            {tr('At most {n} days. Empty: the longest allowed.', { n: data.limits.maxDays })}
          </p>
          {lines && (
            <ul className="divide-y rounded-md border text-sm" data-testid="sub-codes-preview">
              {lines.map((l) => (
                <li key={l.subId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                  <span>{l.name}</span>
                  <span className="font-mono">{l.code}</span>
                  {l.problem ? (
                    <span className="w-full text-destructive">{tr(l.problem)}</span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-400">{tr('Ready')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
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
          {lines && ready > 0 ? (
            <Button onClick={() => run(false)} disabled={busy}>
              {data.needsApproval
                ? tr('Send {n} for approval', { n: ready })
                : tr('{n, plural, one {Make # code} other {Make # codes}}', { n: ready })}
            </Button>
          ) : (
            <Button
              onClick={() => run(true)}
              disabled={busy || !chosen || !pattern.trim() || !(Number(value) > 0)}
            >
              {tr('Preview')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
