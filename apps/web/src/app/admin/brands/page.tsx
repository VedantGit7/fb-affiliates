'use client';

/**
 * Brands and business units (ROL-4). Several brands in one installation, each with its own name,
 * addresses, currency, countries, sender, colour and logo, and whether partners of other brands
 * may join it. Plans, agreements, company details and emails are set per brand on their own
 * screens, in the brand chosen with the switch in the header. Business units are a tree within
 * the brand; partners belong to a unit and staff can be limited to units.
 */
import { ArrowRightLeft, Building2, ChevronRight, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/loyalty-shared';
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
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/useAuth';

interface Brand {
  id: string;
  name: string;
  isActive: boolean;
  domain: string | null;
  trackingDomain: string | null;
  baseCurrency: string;
  countries: string[];
  senderName: string | null;
  senderEmail: string | null;
  replyTo: string | null;
  joinFromOtherBrands: 'off' | 'apply' | 'auto';
  unitLevels: string[];
  theme: { primaryColor?: string; logoUrl?: string };
  partners: number;
  currencyLocked: boolean;
}
interface Unit {
  id: string;
  parentId: string | null;
  name: string;
  depth: number;
  level: string;
  partners: number;
}
interface Units {
  brand: { id: string; name: string };
  levels: string[];
  units: Unit[];
  withoutUnit: number;
}

const JOIN_LABEL = {
  off: 'Not from the portal: they apply on its sign-up page',
  apply: 'They apply from their portal and wait for approval',
  auto: 'They join from their portal at once',
} as const;

const SET_UP = [
  ['Commission plans', '/admin/plans'],
  ['IB plans', '/admin/ib-plans'],
  ['Agreements and countries', '/admin/compliance'],
  ['Company details on invoices', '/admin/invoices'],
  ['Emails', '/admin/emails'],
  ['Program settings', '/admin/program-settings'],
] as const;

export default function BrandsPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('brands.manage') ?? false;
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [units, setUnits] = useState<Units | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [editing, setEditing] = useState<Brand | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const [b, u, s] = await Promise.all([
        api<{ brands: Brand[] }>('/api/admin/brands'),
        api<Units>('/api/admin/brands/units'),
        api<{ current: string }>('/api/admin/brands/switch'),
      ]);
      setBrands(b.brands);
      setUnits(u);
      setCurrent(s.current);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const workIn = async (id: string) => {
    try {
      await api('/api/admin/brands/switch', { method: 'POST', json: { brandId: id } });
      window.location.reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!brands || !units) return <Skeleton className="m-6 h-96" />;
  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">Brands</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Each brand has its own partners, codes, plans, approvals and balances. A partner signs in once and
            joins each brand separately. Everything else in the back office works in the brand chosen in the
            header.
          </p>
        </div>
        {canManage && (
          <Button onClick={() => setCreating(true)} data-testid="brand-new">
            <Plus className="mr-1 h-4 w-4" /> New brand
          </Button>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {brands.map((b) => (
          <Card key={b.id} data-testid={`brand-${b.id}`}>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
                    {b.theme.primaryColor && (
                      <span
                        className="inline-block h-3 w-3 rounded-full"
                        style={{ background: b.theme.primaryColor }}
                        aria-hidden
                      />
                    )}
                    <span className="break-words">{b.name}</span>
                    {b.id === current && <Badge>Working in this brand</Badge>}
                    {!b.isActive && <Badge variant="secondary">Closed</Badge>}
                  </CardTitle>
                  <CardDescription>
                    ID {b.id} · {b.baseCurrency} · {b.partners} partner{b.partners === 1 ? '' : 's'}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-2">
                  {b.id !== current && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => workIn(b.id)}
                      data-testid={`brand-work-${b.id}`}
                    >
                      <ArrowRightLeft className="mr-1 h-4 w-4" /> Work in it
                    </Button>
                  )}
                  {canManage && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditing(b)}
                      data-testid={`brand-edit-${b.id}`}
                    >
                      <Pencil className="mr-1 h-4 w-4" /> Edit
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
                <dt className="text-muted-foreground">Portal address</dt>
                <dd className="break-all">{b.domain ?? 'Not set (the brand switch chooses it)'}</dd>
                <dt className="text-muted-foreground">Tracking links</dt>
                <dd className="break-all">{b.trackingDomain ?? 'The shared tracking address'}</dd>
                <dt className="text-muted-foreground">Countries</dt>
                <dd>{b.countries.length ? b.countries.join(', ') : 'All'}</dd>
                <dt className="text-muted-foreground">Emails from</dt>
                <dd className="break-all">
                  {b.senderEmail
                    ? `${b.senderName ?? b.name} <${b.senderEmail}>`
                    : 'The installation’s sender'}
                </dd>
                <dt className="text-muted-foreground">Partners of other brands</dt>
                <dd>{JOIN_LABEL[b.joinFromOtherBrands]}</dd>
              </dl>
            </CardContent>
          </Card>
        ))}
      </div>

      <UnitsCard units={units} canManage={canManage} onChange={setUnits} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Set up {units.brand.name}</CardTitle>
          <CardDescription>
            These screens are kept per brand and work in the brand chosen in the header.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {SET_UP.map(([label, href]) => (
            <Button key={href} asChild size="sm" variant="outline">
              <Link href={href}>
                {label} <ChevronRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          ))}
        </CardContent>
      </Card>

      {editing && (
        <BrandDialog
          brand={editing}
          onClose={() => setEditing(null)}
          onSaved={(list) => {
            setBrands(list);
            setEditing(null);
            load();
          }}
        />
      )}
      {creating && (
        <NewBrandDialog
          onClose={() => setCreating(false)}
          onSaved={(list) => {
            setBrands(list);
            setCreating(false);
          }}
        />
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function BrandDialog({
  brand,
  onClose,
  onSaved,
}: {
  brand: Brand;
  onClose: () => void;
  onSaved: (b: Brand[]) => void;
}) {
  const [f, setF] = useState({
    name: brand.name,
    isActive: brand.isActive,
    domain: brand.domain ?? '',
    trackingDomain: brand.trackingDomain ?? '',
    baseCurrency: brand.baseCurrency,
    countries: brand.countries.join(', '),
    senderName: brand.senderName ?? '',
    senderEmail: brand.senderEmail ?? '',
    replyTo: brand.replyTo ?? '',
    joinFromOtherBrands: brand.joinFromOtherBrands,
    unitLevels: brand.unitLevels.join(', '),
    primaryColor: brand.theme.primaryColor ?? '',
    logoUrl: brand.theme.logoUrl ?? '',
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((v) => ({ ...v, [k]: e.target.value }));
  const list = (s: string) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ brands: Brand[] }>(`/api/admin/brands/${encodeURIComponent(brand.id)}`, {
        method: 'PATCH',
        json: {
          name: f.name,
          isActive: f.isActive,
          domain: f.domain,
          trackingDomain: f.trackingDomain,
          baseCurrency: f.baseCurrency,
          countries: list(f.countries),
          senderName: f.senderName,
          senderEmail: f.senderEmail,
          replyTo: f.replyTo,
          joinFromOtherBrands: f.joinFromOtherBrands,
          unitLevels: list(f.unitLevels),
          theme: {
            ...(f.primaryColor && { primaryColor: f.primaryColor }),
            ...(f.logoUrl && { logoUrl: f.logoUrl }),
          },
        },
      });
      toast.success('Brand saved');
      onSaved(r.brands);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit {brand.name}</DialogTitle>
          <DialogDescription>Every change is recorded in the audit log.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
          <Field label="Name">
            <Input value={f.name} onChange={set('name')} data-testid="brand-name" />
          </Field>
          <Field
            label="Base currency"
            hint={brand.currencyLocked ? 'Fixed: money is recorded in this brand' : undefined}
          >
            <Input
              value={f.baseCurrency}
              onChange={set('baseCurrency')}
              disabled={brand.currencyLocked}
              maxLength={3}
            />
          </Field>
          <Field label="Portal address" hint="Partners who open it see this brand">
            <Input value={f.domain} onChange={set('domain')} placeholder="partners.example.com" />
          </Field>
          <Field label="Tracking address" hint="Links on it count for this brand">
            <Input value={f.trackingDomain} onChange={set('trackingDomain')} placeholder="go.example.com" />
          </Field>
          <Field
            label="Countries partners may join from"
            hint="Two-letter codes, comma-separated. Empty: all"
          >
            <Input value={f.countries} onChange={set('countries')} placeholder="DE, AT, CH" />
          </Field>
          <Field label="Partners of other brands">
            <Select
              value={f.joinFromOtherBrands}
              onValueChange={(v) =>
                setF((x) => ({ ...x, joinFromOtherBrands: v as Brand['joinFromOtherBrands'] }))
              }
            >
              <SelectTrigger data-testid="brand-join">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(JOIN_LABEL) as (keyof typeof JOIN_LABEL)[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {JOIN_LABEL[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Emails sent as (name)">
            <Input value={f.senderName} onChange={set('senderName')} placeholder={brand.name} />
          </Field>
          <Field label="Emails sent from (address)" hint="Empty: the installation’s sender">
            <Input value={f.senderEmail} onChange={set('senderEmail')} placeholder="partners@example.com" />
          </Field>
          <Field label="Replies go to">
            <Input value={f.replyTo} onChange={set('replyTo')} placeholder="support@example.com" />
          </Field>
          <Field label="Business unit levels" hint="Names from the top down, comma-separated (up to 6)">
            <Input
              value={f.unitLevels}
              onChange={set('unitLevels')}
              placeholder="Region, Country, Desk"
              data-testid="brand-levels"
            />
          </Field>
          <Field label="Colour" hint="# and six hex digits">
            <div className="flex gap-2">
              <Input value={f.primaryColor} onChange={set('primaryColor')} placeholder="#1d4ed8" />
              {/^#[0-9a-fA-F]{6}$/.test(f.primaryColor) && (
                <span className="h-9 w-9 shrink-0 rounded-md border" style={{ background: f.primaryColor }} />
              )}
            </div>
          </Field>
          <Field label="Logo" hint="An https:// address of the image. Empty: the brand’s name">
            <Input value={f.logoUrl} onChange={set('logoUrl')} placeholder="https://…/logo.svg" />
          </Field>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch
              id="brand-open"
              checked={f.isActive}
              onCheckedChange={(v) => setF((x) => ({ ...x, isActive: v }))}
            />
            <Label htmlFor="brand-open">Open: partners can sign up and use the portal</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving} data-testid="brand-save">
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewBrandDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (b: Brand[]) => void }) {
  const [f, setF] = useState({ id: '', name: '', baseCurrency: 'USD' });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ brands: Brand[] }>('/api/admin/brands', { method: 'POST', json: f });
      toast.success('Brand created. Work in it to set up its plans and agreements.');
      onSaved(r.brands);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New brand</DialogTitle>
          <DialogDescription>
            It starts with no partners, plans or agreements. Its ID is used in addresses and cannot change.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Name">
            <Input
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
              data-testid="new-brand-name"
            />
          </Field>
          <Field label="ID" hint="2–20 lowercase letters, digits or dashes">
            <Input
              value={f.id}
              onChange={(e) => setF({ ...f, id: e.target.value })}
              data-testid="new-brand-id"
            />
          </Field>
          <Field label="Base currency">
            <Input
              value={f.baseCurrency}
              maxLength={3}
              onChange={(e) => setF({ ...f, baseCurrency: e.target.value.toUpperCase() })}
            />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving} data-testid="new-brand-save">
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UnitsCard({
  units,
  canManage,
  onChange,
}: {
  units: Units;
  canManage: boolean;
  onChange: (u: Units) => void;
}) {
  const [dialog, setDialog] = useState<
    { mode: 'add'; parent: Unit | null } | { mode: 'edit'; unit: Unit } | null
  >(null);
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const ordered: Unit[] = [];
  const walk = (parent: string | null) => {
    for (const u of units.units.filter((x) => x.parentId === parent)) {
      ordered.push(u);
      walk(u.id);
    }
  };
  walk(null);

  const open = (d: NonNullable<typeof dialog>) => {
    setDialog(d);
    setName(d.mode === 'edit' ? d.unit.name : '');
    setParentId(d.mode === 'edit' ? (d.unit.parentId ?? '') : '');
  };
  const run = async (url: string, method: string, json?: unknown) => {
    setBusy(true);
    try {
      onChange(await api<Units>(url, { method, json }));
      setDialog(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const levelBelow = (u: Unit | null) => units.levels[u ? u.depth + 1 : 0] ?? `Level ${u ? u.depth + 2 : 1}`;

  return (
    <Card data-testid="units">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            <Building2 className="h-4 w-4" /> Business units of {units.brand.name}
          </CardTitle>
          <CardDescription>
            {units.levels.length ? `Levels: ${units.levels.join(' › ')}. ` : ''}
            Partners belong to a unit; staff can be limited to units and everything below them.{' '}
            {units.withoutUnit} partner{units.withoutUnit === 1 ? ' is' : 's are'} in no unit.
          </CardDescription>
        </div>
        {canManage && (
          <Button size="sm" onClick={() => open({ mode: 'add', parent: null })} data-testid="unit-add-top">
            <Plus className="mr-1 h-4 w-4" /> Add {levelBelow(null).toLowerCase()}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {ordered.length === 0 ? (
          <p className="text-sm text-muted-foreground">No business units yet.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {ordered.map((u) => (
              <li
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 pr-2"
                style={{ paddingLeft: `${0.75 + u.depth * 1.25}rem` }}
                data-testid="unit-row"
              >
                <div className="min-w-0">
                  <span className="font-medium break-words">{u.name}</span>{' '}
                  <span className="text-xs text-muted-foreground">
                    {u.level} · {u.partners} partner{u.partners === 1 ? '' : 's'}
                  </span>
                </div>
                {canManage && (
                  <div className="flex gap-1">
                    {u.depth < 5 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => open({ mode: 'add', parent: u })}
                        aria-label={`Add below ${u.name}`}
                      >
                        <Plus className="h-4 w-4" />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => open({ mode: 'edit', unit: u })}
                      aria-label={`Edit ${u.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${u.name}`}
                      onClick={() => run(`/api/admin/brands/units/${u.id}`, 'DELETE')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {dialog && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {dialog.mode === 'add'
                  ? `Add ${levelBelow(dialog.parent).toLowerCase()}${dialog.parent ? ` under ${dialog.parent.name}` : ''}`
                  : `Edit ${dialog.unit.name}`}
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} data-testid="unit-name" />
              </Field>
              {dialog.mode === 'edit' && (
                <Field label="Under">
                  <Select value={parentId || 'top'} onValueChange={(v) => setParentId(v === 'top' ? '' : v)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="top">The top</SelectItem>
                      {ordered
                        .filter((u) => u.id !== dialog.unit.id)
                        .map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {'— '.repeat(u.depth)}
                            {u.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                disabled={busy}
                data-testid="unit-save"
                onClick={() =>
                  dialog.mode === 'add'
                    ? run('/api/admin/brands/units', 'POST', { name, parentId: dialog.parent?.id ?? null })
                    : run(`/api/admin/brands/units/${dialog.unit.id}`, 'PATCH', {
                        name,
                        parentId: parentId || null,
                      })
                }
              >
                {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}
