'use client';

/**
 * The KPI dictionary (SPEC COM-16): the KPIs plans and reports can use. The built-in ones come
 * from the platform's data; staff add their own as formulas over other KPIs, without code.
 */
import { Archive, Loader2, Pencil, Plus, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

type Kind = 'count' | 'money' | 'rate' | 'number';
interface BuiltinKpi {
  key: string;
  label: string;
  kind: Kind;
  help: string;
  partner: boolean;
  source: 'data' | 'derived';
}
interface FormulaKpi {
  id: string;
  key: string;
  label: string;
  description: string | null;
  kind: Kind;
  formula: string;
  partner: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  problem: string | null;
  usedBy: string[];
}

const KIND_LABEL: Record<Kind, string> = {
  count: 'Count',
  money: 'Money',
  rate: 'Rate',
  number: 'Number',
};

async function api<T>(url: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.json ? 'POST' : 'GET'),
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** A value in the KPI's own units, for people: money in dollars, rates in %. */
function show(kind: Kind, v: number): string {
  if (kind === 'money')
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(v / 100);
  if (kind === 'rate') return `${(v * 100).toFixed(2)}%`;
  return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2);
}

export default function KpisPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('plans.manage') ?? false;
  const [loading, setLoading] = useState(true);
  const [builtin, setBuiltin] = useState<BuiltinKpi[]>([]);
  const [formulas, setFormulas] = useState<FormulaKpi[]>([]);
  const [editing, setEditing] = useState<FormulaKpi | 'new' | null>(null);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api<{ builtin: BuiltinKpi[]; formulas: FormulaKpi[] }>('/api/admin/kpis');
      setBuiltin(data.builtin);
      setFormulas(data.formulas);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not load the KPIs');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const archive = async (k: FormulaKpi, status: 'ACTIVE' | 'ARCHIVED') => {
    try {
      await api(`/api/admin/kpis/${k.id}`, { method: 'PATCH', json: { status } });
      toast.success(status === 'ARCHIVED' ? `${k.label} archived` : `${k.label} restored`);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not change the KPI');
    }
  };

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f
      ? builtin.filter((k) => k.key.toLowerCase().includes(f) || k.label.toLowerCase().includes(f))
      : builtin;
  }, [builtin, filter]);

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">KPI dictionary</h1>
        <p className="text-sm text-muted-foreground">
          The measures commission plans and reports can use. Add your own as a formula over other KPIs.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle>Your formula KPIs</CardTitle>
            <CardDescription>
              Money is in cents and rates are 0–1, as stored. Use + − × ÷, brackets, percentages (20%) and
              min, max, abs, round, floor, ceil. Dividing by zero gives 0.
            </CardDescription>
          </div>
          {canManage && (
            <Button onClick={() => setEditing('new')}>
              <Plus className="mr-2 h-4 w-4" /> New KPI
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {loading ? (
            <Skeleton className="h-24 w-full" />
          ) : formulas.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No formula KPIs yet. For example, “net after payouts” could be{' '}
              <code className="rounded bg-muted px-1">netRevenueCents - traderPayoutCents</code>.
            </p>
          ) : (
            formulas.map((k) => (
              <div
                key={k.id}
                data-testid={`kpi-${k.key}`}
                className={`rounded-md border p-3 ${k.status === 'ARCHIVED' ? 'opacity-60' : ''}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">
                      {k.label} <span className="font-mono text-xs text-muted-foreground">{k.key}</span>
                    </div>
                    {k.description && <div className="text-sm text-muted-foreground">{k.description}</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Badge variant="outline">{KIND_LABEL[k.kind]}</Badge>
                    {k.partner && <Badge variant="outline">Partners see it</Badge>}
                    {k.status === 'ARCHIVED' && <Badge className="bg-gray-100 text-gray-700">Archived</Badge>}
                    {canManage && k.status === 'ACTIVE' && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Edit ${k.label}`}
                          onClick={() => setEditing(k)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Archive ${k.label}`}
                          onClick={() => archive(k, 'ARCHIVED')}
                        >
                          <Archive className="h-4 w-4" />
                        </Button>
                      </>
                    )}
                    {canManage && k.status === 'ARCHIVED' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Restore ${k.label}`}
                        onClick={() => archive(k, 'ACTIVE')}
                      >
                        <RotateCcw className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
                <pre className="mt-2 whitespace-pre-wrap break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                  {k.formula}
                </pre>
                {k.problem && (
                  <p className="mt-1 text-xs text-red-700" role="alert">
                    Not worked out: {k.problem}
                  </p>
                )}
                {k.usedBy.length > 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">Used by {k.usedBy.join(', ')}</p>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle>Built-in KPIs</CardTitle>
            <CardDescription>
              Counted from clicks, traders and platform events, or worked out from those. Use the key in
              formulas and plan rules.
            </CardDescription>
          </div>
          <Input
            aria-label="Find a KPI"
            placeholder="Find a KPI"
            className="w-48"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </CardHeader>
        <CardContent>
          {loading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <div className="@container">
              <dl className="grid gap-x-6 gap-y-3 @xl:grid-cols-2">
                {shown.map((k) => (
                  <div key={k.key} className="min-w-0 border-b pb-2" data-testid={`builtin-${k.key}`}>
                    <dt className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {k.label}
                      <span className="font-mono text-xs font-normal text-muted-foreground">{k.key}</span>
                    </dt>
                    <dd className="text-xs text-muted-foreground">
                      {KIND_LABEL[k.kind]} · {k.source === 'data' ? 'from data' : 'worked out'}
                      {k.partner ? ' · partners see it' : ''} — {k.help}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </CardContent>
      </Card>

      {editing && (
        <KpiDialog
          kpi={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function KpiDialog({
  kpi,
  onClose,
  onSaved,
}: {
  kpi: FormulaKpi | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [key, setKey] = useState(kpi?.key ?? '');
  const [label, setLabel] = useState(kpi?.label ?? '');
  const [description, setDescription] = useState(kpi?.description ?? '');
  const [kind, setKind] = useState<Kind>(kpi?.kind ?? 'number');
  const [formula, setFormula] = useState(kpi?.formula ?? '');
  const [partner, setPartner] = useState(kpi?.partner ?? false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{
    ok: boolean;
    error?: string;
    value?: number;
    refs?: string[];
  } | null>(null);

  // Try the formula as staff type (after a short pause)
  useEffect(() => {
    if (!formula.trim()) {
      setPreview(null);
      return;
    }
    const t = setTimeout(() => {
      api<{ ok: boolean; error?: string; value?: number; refs?: string[] }>('/api/admin/kpis/preview', {
        json: { formula, ...(kpi && { key: kpi.key }) },
      })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 350);
    return () => clearTimeout(t);
  }, [formula, kpi]);

  const save = async () => {
    setSaving(true);
    try {
      const body = { label, description: description || null, kind, formula, partner };
      if (kpi) await api(`/api/admin/kpis/${kpi.id}`, { method: 'PATCH', json: body });
      else await api('/api/admin/kpis', { json: { key, ...body } });
      toast.success(kpi ? 'KPI saved' : 'KPI added');
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save the KPI');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{kpi ? `Edit ${kpi.label}` : 'New formula KPI'}</DialogTitle>
          <DialogDescription>
            Plans and reports pick it up straight away. The key cannot be changed later.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="kpi-label">Name</Label>
            <Input id="kpi-label" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="kpi-key">Key</Label>
            <Input
              id="kpi-key"
              className="font-mono"
              placeholder="netAfterPayouts"
              value={key}
              disabled={!!kpi}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="kpi-formula">Formula</Label>
            <Textarea
              id="kpi-formula"
              rows={3}
              className="font-mono"
              placeholder="netRevenueCents - traderPayoutCents"
              value={formula}
              onChange={(e) => setFormula(e.target.value)}
            />
            <div className="min-h-5 text-xs" aria-live="polite" data-testid="kpi-preview">
              {preview &&
                (preview.ok ? (
                  <span className="text-green-700">
                    Works. Last 30 days, whole programme: {show(kind, preview.value ?? 0)}
                  </span>
                ) : (
                  <span className="text-red-700">{preview.error}</span>
                ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label>Shown as</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
              <SelectTrigger aria-label="Shown as">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="number">A number</SelectItem>
                <SelectItem value="count">A count</SelectItem>
                <SelectItem value="money">Money (the formula gives cents)</SelectItem>
                <SelectItem value="rate">A rate (the formula gives 0–1)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2 pt-6">
            <Checkbox id="kpi-partner" checked={partner} onCheckedChange={(v) => setPartner(v === true)} />
            <Label htmlFor="kpi-partner">Partners can add it to their reports</Label>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="kpi-description">Description</Label>
            <Input
              id="kpi-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            disabled={saving || label.trim().length < 2 || !formula.trim() || (!kpi && !key.trim())}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {kpi ? 'Save' : 'Add KPI'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
