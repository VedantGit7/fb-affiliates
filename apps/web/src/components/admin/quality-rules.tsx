'use client';

/**
 * Customer quality rules (SPEC DRM-1): each rule holds matching sales for a window, then releases
 * them, sends them to review, or rejects them depending on what the customer did (refunds, trading).
 * Staff with fraud.manage add, change, switch off and delete rules; others see them.
 */
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

type Event = 'FIRST_PURCHASE' | 'PURCHASE' | 'RESET';
type Check = 'REFUND' | 'NO_TRADING';
type Action = 'REVIEW' | 'REJECT';

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  event: Event;
  check: Check;
  percent: string | null;
  minTrades: number | null;
  durationHours: number;
  action: Action;
  countries: string[];
  productTypes: string[];
  minAmountCents: number | null;
  trustLevels: string[];
  partnerMessage: string | null;
  text: string;
  partnerText: string;
  held: number;
}

interface Data {
  canManage: boolean;
  currency: string;
  rules: Rule[];
}

const EVENTS: { key: Event; label: string }[] = [
  { key: 'FIRST_PURCHASE', label: 'A customer’s first purchase' },
  { key: 'PURCHASE', label: 'Any purchase' },
  { key: 'RESET', label: 'A reset' },
];
const CHECKS: { key: Check; label: string }[] = [
  { key: 'REFUND', label: 'Refunds and chargebacks' },
  { key: 'NO_TRADING', label: 'No trading' },
];
const ACTIONS: { key: Action; label: string }[] = [
  { key: 'REVIEW', label: 'Send it to review' },
  { key: 'REJECT', label: 'Reject it' },
];
const PRODUCT_TYPES = [
  { key: 'CHALLENGE', label: 'Challenges' },
  { key: 'RESET', label: 'Resets' },
  { key: 'ADDON', label: 'Add-ons' },
  { key: 'OTHER', label: 'Other' },
];
const TRUST_LEVELS = [
  { key: 'NEW', label: 'New' },
  { key: 'STANDARD', label: 'Standard' },
  { key: 'TRUSTED', label: 'Trusted' },
];

interface Form {
  name: string;
  enabled: boolean;
  event: Event;
  check: Check;
  percent: string;
  minTrades: string;
  duration: string;
  unit: 'hours' | 'days';
  action: Action;
  countries: string;
  productTypes: string[];
  minAmount: string;
  trustLevels: string[];
  partnerMessage: string;
}

const EMPTY: Form = {
  name: '',
  enabled: true,
  event: 'FIRST_PURCHASE',
  check: 'REFUND',
  percent: '50',
  minTrades: '1',
  duration: '48',
  unit: 'hours',
  action: 'REVIEW',
  countries: '',
  productTypes: [],
  minAmount: '',
  trustLevels: [],
  partnerMessage: '',
};

function toForm(r: Rule): Form {
  const days = r.durationHours % 24 === 0;
  return {
    name: r.name,
    enabled: r.enabled,
    event: r.event,
    check: r.check,
    percent: r.percent == null ? '50' : String(Number(r.percent)),
    minTrades: String(r.minTrades ?? 1),
    duration: String(days ? r.durationHours / 24 : r.durationHours),
    unit: days ? 'days' : 'hours',
    action: r.action,
    countries: r.countries.join(', '),
    productTypes: r.productTypes,
    minAmount: r.minAmountCents == null ? '' : (r.minAmountCents / 100).toFixed(2),
    trustLevels: r.trustLevels,
    partnerMessage: r.partnerMessage ?? '',
  };
}

/** The form as the API takes it, or a message saying what to fix. */
function toBody(f: Form): Record<string, unknown> | string {
  const n = Number(f.duration);
  if (!Number.isInteger(n) || n < 1) return 'The window is a whole number of hours or days';
  const hours = f.unit === 'days' ? n * 24 : n;
  if (hours > 720) return 'The window is at most 30 days';
  const countries = f.countries
    .split(/[\s,]+/)
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  const bad = countries.find((c) => !/^[A-Z]{2}$/.test(c));
  if (bad) return `Countries are two-letter codes (like GB, DE): “${bad}” is not`;
  let minAmountCents: number | null = null;
  if (f.minAmount.trim()) {
    const v = Number(f.minAmount);
    if (!Number.isFinite(v) || v < 0) return 'The minimum sale is an amount, like 50 or 99.50';
    minAmountCents = Math.round(v * 100);
  }
  return {
    name: f.name,
    enabled: f.enabled,
    event: f.event,
    check: f.check,
    percent: f.check === 'REFUND' ? f.percent.trim() : null,
    minTrades: f.check === 'NO_TRADING' ? Number(f.minTrades) : null,
    durationHours: hours,
    action: f.action,
    countries,
    productTypes: f.productTypes,
    minAmountCents,
    trustLevels: f.trustLevels,
    partnerMessage: f.partnerMessage.trim() || null,
  };
}

function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { key: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((o) => (
          <span key={o.key} className="flex items-center gap-2 text-sm">
            <Checkbox
              id={`${label}-${o.key}`}
              checked={value.includes(o.key)}
              onCheckedChange={(on) => onChange(on ? [...value, o.key] : value.filter((x) => x !== o.key))}
            />
            <Label htmlFor={`${label}-${o.key}`} className="font-normal">
              {o.label}
            </Label>
          </span>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">None ticked means any.</p>
    </fieldset>
  );
}

export function QualityRules() {
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/fraud/quality-rules');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const send = async (url: string, method: string, body?: unknown) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const out = res.status === 204 ? {} : await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error ?? `Request failed (${res.status})`);
      await load();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!editing) return;
    const body = toBody(editing.form);
    if (typeof body === 'string') return toast.error(body);
    const ok = editing.id
      ? await send(`/api/admin/fraud/quality-rules/${editing.id}`, 'PUT', body)
      : await send('/api/admin/fraud/quality-rules', 'POST', body);
    if (ok) {
      toast.success(editing.id ? 'Rule saved' : 'Rule added');
      setEditing(null);
    }
  };

  const toggle = async (r: Rule, enabled: boolean) => {
    const body = toBody({ ...toForm(r), enabled });
    if (typeof body === 'string') return toast.error(body);
    if (await send(`/api/admin/fraud/quality-rules/${r.id}`, 'PUT', body))
      toast.success(enabled ? `“${r.name}” is on` : `“${r.name}” is off`);
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) =>
    setEditing((e) => (e ? { ...e, form: { ...e.form, [k]: v } } : e));
  const f = editing?.form;

  if (!data) return <Skeleton className="h-48 w-full" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl flex-[1_1_20rem] text-sm text-muted-foreground">
          A sale a rule matches waits out the rule’s window, earning nothing and not counting toward tiers.
          Then it earns if the customer passed the check; if not, it goes to review, or is rejected when the
          rule says so. The partner is told why. Changing a rule does not change sales it already holds.
        </p>
        {data.canManage && (
          <Button onClick={() => setEditing({ id: null, form: EMPTY })}>
            <Plus className="mr-1 h-4 w-4" /> Add a rule
          </Button>
        )}
      </div>

      {data.rules.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No customer quality rules. Every sale counts as soon as it passes the fraud check.
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-3">
          {data.rules.map((r) => (
            <li key={r.id}>
              <Card data-testid="quality-rule">
                <CardContent className="space-y-2 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-[1_1_16rem] space-y-1">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="[overflow-wrap:anywhere]">{r.name}</span>
                        {!r.enabled && <Badge variant="secondary">Off</Badge>}
                        {r.held > 0 && (
                          <Badge variant="outline">Holds {r.held === 1 ? '1 sale' : `${r.held} sales`}</Badge>
                        )}
                      </div>
                      <p className="text-sm [overflow-wrap:anywhere]" data-testid="quality-rule-text">
                        {r.text}
                      </p>
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        Partners are told: {r.partnerText}
                      </p>
                    </div>
                    {data.canManage && (
                      <div className="flex items-center gap-1">
                        <Switch
                          checked={r.enabled}
                          disabled={busy}
                          aria-label={`${r.name} on`}
                          onCheckedChange={(on) => toggle(r, on)}
                        />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Change ${r.name}`}
                          onClick={() => setEditing({ id: r.id, form: toForm(r) })}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete ${r.name}`}
                          onClick={() => setDeleting(r)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editing?.id ? 'Change the rule' : 'Add a customer quality rule'}</DialogTitle>
            <DialogDescription>Which sales it holds, for how long, and what it checks.</DialogDescription>
          </DialogHeader>
          {f && (
            <div className="space-y-4">
              <div className="space-y-1">
                <Label htmlFor="q-name">Name</Label>
                <Input
                  id="q-name"
                  maxLength={100}
                  value={f.name}
                  placeholder="Quick refunds on first purchases"
                  onChange={(e) => set('name', e.target.value)}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="q-event">Sales it holds</Label>
                  <Select value={f.event} onValueChange={(v) => set('event', v as Event)}>
                    <SelectTrigger id="q-event" aria-label="Sales it holds">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EVENTS.map((x) => (
                        <SelectItem key={x.key} value={x.key}>
                          {x.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="q-duration">Window</Label>
                  <div className="flex gap-2">
                    <Input
                      id="q-duration"
                      inputMode="numeric"
                      className="w-24"
                      value={f.duration}
                      onChange={(e) => set('duration', e.target.value)}
                    />
                    <Select value={f.unit} onValueChange={(v) => set('unit', v as Form['unit'])}>
                      <SelectTrigger aria-label="Window unit" className="w-28">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="hours">hours</SelectItem>
                        <SelectItem value="days">days</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="q-check">Check</Label>
                  <Select value={f.check} onValueChange={(v) => set('check', v as Check)}>
                    <SelectTrigger id="q-check" aria-label="Check">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CHECKS.map((x) => (
                        <SelectItem key={x.key} value={x.key}>
                          {x.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {f.check === 'REFUND' ? (
                  <div className="space-y-1">
                    <Label htmlFor="q-percent">Fails when refunded (%)</Label>
                    <Input
                      id="q-percent"
                      inputMode="decimal"
                      value={f.percent}
                      onChange={(e) => set('percent', e.target.value)}
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="q-trades">Trades needed</Label>
                    <Input
                      id="q-trades"
                      inputMode="numeric"
                      value={f.minTrades}
                      onChange={(e) => set('minTrades', e.target.value)}
                    />
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="q-action">When it fails</Label>
                  <Select value={f.action} onValueChange={(v) => set('action', v as Action)}>
                    <SelectTrigger id="q-action" aria-label="When it fails">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ACTIONS.map((x) => (
                        <SelectItem key={x.key} value={x.key}>
                          {x.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="q-min">Only sales of at least ({data.currency})</Label>
                  <Input
                    id="q-min"
                    inputMode="decimal"
                    placeholder="Any amount"
                    value={f.minAmount}
                    onChange={(e) => set('minAmount', e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="q-countries">Only customers from</Label>
                <Input
                  id="q-countries"
                  placeholder="Any country, or codes like GB, DE"
                  value={f.countries}
                  onChange={(e) => set('countries', e.target.value)}
                />
              </div>
              <Choices
                label="Only products of type"
                options={PRODUCT_TYPES}
                value={f.productTypes}
                onChange={(v) => set('productTypes', v)}
              />
              <Choices
                label="Only partners at trust level"
                options={TRUST_LEVELS}
                value={f.trustLevels}
                onChange={(v) => set('trustLevels', v)}
              />
              <div className="space-y-1">
                <Label htmlFor="q-message">What partners are told</Label>
                <Textarea
                  id="q-message"
                  maxLength={300}
                  placeholder="Leave empty for a message written from the rule"
                  value={f.partnerMessage}
                  onChange={(e) => set('partnerMessage', e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Shown on the partner’s Traders page while a sale waits, and if it fails.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Switch id="q-enabled" checked={f.enabled} onCheckedChange={(on) => set('enabled', on)} />
                <Label htmlFor="q-enabled">On</Label>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button disabled={busy || (f?.name.trim().length ?? 0) < 2} onClick={save}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editing?.id ? 'Save rule' : 'Add rule'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              New sales are no longer held by it. Sales it already holds keep waiting and are checked as the
              rule was when they were held.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (deleting && (await send(`/api/admin/fraud/quality-rules/${deleting.id}`, 'DELETE')))
                  toast.success('Rule deleted');
                setDeleting(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
