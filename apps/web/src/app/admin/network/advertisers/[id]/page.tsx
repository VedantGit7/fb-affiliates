'use client';

/**
 * One advertiser (NET-1): details, the brand's own advertiser fields, caps over all its offers,
 * contacts, offers, the Events API connection it reports results through, and this month's money.
 */
import { ArrowLeft, Copy, Loader2, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AdvertiserLogins } from '@/components/admin/advertiser-logins';
import {
  api,
  type Field,
  numOrNull,
  OfferBadge,
  type Status,
  type Totals,
  TotalsRow,
} from '@/components/admin/network-shared';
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
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: string | null;
  isPrimary: boolean;
}
interface Detail {
  currency: string;
  statuses: Status[];
  fields: Field[];
  advertiser: {
    id: string;
    name: string;
    companyName: string | null;
    website: string | null;
    status: string;
    notes: string | null;
    customFields: Record<string, string | number>;
    dailyCap: number | null;
    monthlyCap: number | null;
    monthlyBudget: number | null;
    billingAddress: string | null;
    billingEmail: string | null;
    taxId: string | null;
    contacts: Contact[];
    offers: { id: string; name: string; status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED'; visibility: string }[];
    connectors: { id: string; name: string; status: string; lastSyncAt: string | null }[];
  };
  month: Totals;
}

const str = (v: number | null | undefined) => (v == null ? '' : String(v));

export default function AdvertiserPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('network.manage') ?? false;
  const canSignInAs = user?.permissions?.includes('network.login_as') ?? false;
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [contact, setContact] = useState<Partial<Contact> | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<Detail>(`/api/admin/network/advertisers/${id}`);
      setD(r);
      const a = r.advertiser;
      setForm({
        name: a.name,
        companyName: a.companyName ?? '',
        website: a.website ?? '',
        status: a.status,
        notes: a.notes ?? '',
        dailyCap: str(a.dailyCap),
        monthlyCap: str(a.monthlyCap),
        monthlyBudget: str(a.monthlyBudget),
        billingAddress: a.billingAddress ?? '',
        billingEmail: a.billingEmail ?? '',
        taxId: a.taxId ?? '',
      });
      setCustom(Object.fromEntries(Object.entries(a.customFields ?? {}).map(([k, v]) => [k, String(v)])));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/admin/network/advertisers/${id}`, {
        method: 'PATCH',
        json: {
          name: form.name,
          companyName: form.companyName,
          website: form.website,
          status: form.status,
          notes: form.notes,
          dailyCap: numOrNull(form.dailyCap ?? ''),
          monthlyCap: numOrNull(form.monthlyCap ?? ''),
          monthlyBudget: numOrNull(form.monthlyBudget ?? ''),
          billingAddress: form.billingAddress,
          billingEmail: form.billingEmail,
          taxId: form.taxId,
          customFields: custom,
        },
      });
      toast.success('Advertiser saved');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveContact = async () => {
    if (!contact) return;
    const json = {
      name: contact.name ?? '',
      email: contact.email ?? '',
      phone: contact.phone ?? '',
      role: contact.role ?? '',
      isPrimary: !!contact.isPrimary,
    };
    try {
      await api(
        contact.id
          ? `/api/admin/network/contacts/${contact.id}`
          : `/api/admin/network/advertisers/${id}/contacts`,
        {
          method: contact.id ? 'PATCH' : 'POST',
          json,
        },
      );
      setContact(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const removeContact = async (cid: string) => {
    try {
      await api(`/api/admin/network/contacts/${cid}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const connect = async () => {
    try {
      const r = await api<{ signingSecret: string }>(`/api/admin/network/advertisers/${id}/connector`, {
        method: 'POST',
      });
      setSecret(r.signingSecret);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (!d) return <Skeleton className="m-6 h-96" />;
  const a = d.advertiser;
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <Link
          href="/admin/network"
          className="inline-flex items-center text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="mr-1 h-4 w-4" /> Network
        </Link>
        <h1 className="mt-1 text-2xl font-semibold" data-testid="advertiser-name">
          {a.name}
        </h1>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>This month</CardTitle>
          <CardDescription>What this advertiser pays for its results, and how it is shared.</CardDescription>
        </CardHeader>
        <CardContent>
          <TotalsRow totals={d.month} currency={d.currency} />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 [&>*]:min-w-0">
            <div className="grid gap-1">
              <Label htmlFor="a-name">Name</Label>
              <Input id="a-name" value={form.name ?? ''} onChange={set('name')} disabled={!canManage} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="a-company">Company</Label>
              <Input
                id="a-company"
                value={form.companyName ?? ''}
                onChange={set('companyName')}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="a-web">Website</Label>
              <Input
                id="a-web"
                value={form.website ?? ''}
                onChange={set('website')}
                disabled={!canManage}
                placeholder="https://"
              />
            </div>
            <div className="grid gap-1">
              <Label>Status</Label>
              <Select
                value={form.status}
                onValueChange={(v) => setForm({ ...form, status: v })}
                disabled={!canManage}
              >
                <SelectTrigger aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {d.statuses.map((s) => (
                    <SelectItem key={s.key} value={s.key}>
                      {s.label}
                      {s.active ? '' : ' (results not taken)'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {d.fields.map((f) => (
              <div key={f.key} className="grid gap-1" data-testid={`custom-${f.key}`}>
                <Label htmlFor={`f-${f.key}`}>
                  {f.label}
                  {f.required ? ' *' : ''}
                </Label>
                {f.type === 'select' ? (
                  <Select
                    value={custom[f.key] ?? ''}
                    onValueChange={(v) => setCustom({ ...custom, [f.key]: v })}
                    disabled={!canManage}
                  >
                    <SelectTrigger id={`f-${f.key}`} aria-label={f.label}>
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {(f.options ?? []).map((o) => (
                        <SelectItem key={o} value={o}>
                          {o}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id={`f-${f.key}`}
                    type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
                    value={custom[f.key] ?? ''}
                    onChange={(e) => setCustom({ ...custom, [f.key]: e.target.value })}
                    disabled={!canManage}
                  />
                )}
              </div>
            ))}
            <div className="grid gap-1">
              <Label htmlFor="a-notes">Notes (staff only)</Label>
              <Textarea id="a-notes" value={form.notes ?? ''} onChange={set('notes')} disabled={!canManage} />
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Caps over all its offers</CardTitle>
              <CardDescription>
                Results past a cap are not taken: nothing is paid or charged. Empty means no cap. Each offer
                has caps of its own too.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3 [&>*]:min-w-0">
              <div className="grid gap-1">
                <Label htmlFor="a-day">Results a day</Label>
                <Input
                  id="a-day"
                  type="number"
                  min={0}
                  value={form.dailyCap ?? ''}
                  onChange={set('dailyCap')}
                  disabled={!canManage}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="a-month">Results a month</Label>
                <Input
                  id="a-month"
                  type="number"
                  min={0}
                  value={form.monthlyCap ?? ''}
                  onChange={set('monthlyCap')}
                  disabled={!canManage}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="a-budget">Budget a month ({d.currency})</Label>
                <Input
                  id="a-budget"
                  type="number"
                  min={0}
                  value={form.monthlyBudget ?? ''}
                  onChange={set('monthlyBudget')}
                  disabled={!canManage}
                />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Billing</CardTitle>
              <CardDescription>
                Who its invoices are made out to: the company name above (or the name), and these. Copied onto
                each invoice when it is issued.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 [&>*]:min-w-0">
              <div className="grid gap-1">
                <Label htmlFor="a-bill-address">Billing address</Label>
                <Textarea
                  id="a-bill-address"
                  rows={2}
                  maxLength={500}
                  value={form.billingAddress ?? ''}
                  onChange={set('billingAddress')}
                  disabled={!canManage}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
                <div className="grid gap-1">
                  <Label htmlFor="a-bill-email">Billing email</Label>
                  <Input
                    id="a-bill-email"
                    type="email"
                    maxLength={200}
                    value={form.billingEmail ?? ''}
                    onChange={set('billingEmail')}
                    disabled={!canManage}
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="a-tax">Tax ID / VAT number</Label>
                  <Input
                    id="a-tax"
                    maxLength={60}
                    value={form.taxId ?? ''}
                    onChange={set('taxId')}
                    disabled={!canManage}
                  />
                </div>
              </div>
            </CardContent>
          </Card>
          {canManage && (
            <Button onClick={save} disabled={busy} data-testid="save-advertiser">
              {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}{' '}
              Save advertiser
            </Button>
          )}

          <AdvertiserLogins advertiserId={a.id} canManage={canManage} canSignInAs={canSignInAs} />

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle>Contacts</CardTitle>
              </div>
              {canManage && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setContact({ isPrimary: a.contacts.length === 0 })}
                >
                  <Plus className="mr-1 h-4 w-4" /> Add contact
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2">
              {a.contacts.length === 0 && <p className="text-sm text-muted-foreground">No contacts yet.</p>}
              {a.contacts.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
                  data-testid="contact-row"
                >
                  <div className="min-w-0">
                    <div className="font-medium">
                      {c.name} {c.isPrimary && <Badge variant="outline">Main</Badge>}
                    </div>
                    <div className="break-all text-xs text-muted-foreground">
                      {[c.role, c.email, c.phone].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  {canManage && (
                    <div className="flex gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${c.name}`}
                        onClick={() => setContact(c)}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove ${c.name}`}
                        onClick={() => removeContact(c.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Offers</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {a.offers.length === 0 && (
              <p className="text-sm text-muted-foreground">No offers yet: add one on the Network page.</p>
            )}
            {a.offers.map((o) => (
              <div key={o.id} className="flex items-center justify-between gap-2 border-t pt-2">
                <Link className="font-medium hover:underline" href={`/admin/network/offers/${o.id}`}>
                  {o.name}
                </Link>
                <OfferBadge status={o.status} />
              </div>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle>Results connection</CardTitle>
              <CardDescription>
                The advertiser sends its results (sign-ups, purchases, refunds) to the Events API with this
                connection, naming the offer and goal or sending back the click ID of the offer link. It
                starts paused: turn it on in Integrations.
              </CardDescription>
            </div>
            {canManage && (
              <Button size="sm" variant="outline" onClick={connect} data-testid="add-connection">
                <Plus className="mr-1 h-4 w-4" /> New connection
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2">
            {a.connectors.length === 0 && <p className="text-sm text-muted-foreground">No connection yet.</p>}
            {a.connectors.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                <div className="min-w-0">
                  <div className="font-medium">{c.name}</div>
                  <div className="break-all text-xs text-muted-foreground">X-FB-Connector: {c.id}</div>
                </div>
                <Badge variant={c.status === 'ACTIVE' ? 'default' : 'secondary'}>
                  {c.status.toLowerCase()}
                </Badge>
              </div>
            ))}
            {a.connectors.length > 0 && (
              <Link className="text-sm underline" href="/admin/integrations">
                Open Integrations
              </Link>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={!!contact} onOpenChange={(o) => !o && setContact(null)}>
        <DialogContent className="overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>{contact?.id ? 'Edit contact' : 'Add contact'}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 [&>*]:min-w-0">
            {(['name', 'role', 'email', 'phone'] as const).map((k) => (
              <div key={k} className="grid gap-1">
                <Label htmlFor={`c-${k}`}>{k.charAt(0).toUpperCase() + k.slice(1)}</Label>
                <Input
                  id={`c-${k}`}
                  value={(contact?.[k] as string | null | undefined) ?? ''}
                  onChange={(e) => setContact({ ...contact, [k]: e.target.value })}
                />
              </div>
            ))}
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={!!contact?.isPrimary}
                onCheckedChange={(v) => setContact({ ...contact, isPrimary: v })}
              />
              Main contact
            </label>
          </div>
          <DialogFooter>
            <Button onClick={saveContact} disabled={!contact?.name?.trim()}>
              Save contact
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent className="overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>Signing secret</DialogTitle>
            <DialogDescription>
              Give it to the advertiser. It is shown only now: it signs every request (X-FB-Signature).
            </DialogDescription>
          </DialogHeader>
          <code className="block break-all rounded bg-muted p-2 text-xs" data-testid="signing-secret">
            {secret}
          </code>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(secret ?? '');
                toast.success('Copied');
              }}
            >
              <Copy className="mr-1 h-4 w-4" /> Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
