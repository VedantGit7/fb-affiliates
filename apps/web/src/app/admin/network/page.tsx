'use client';

/**
 * Network mode (P4 steps 4.10 and 4.11, NET-1 to NET-6): advertisers, their offers, partners'
 * requests to promote offers, the results they report with what each pays and the margin (the
 * network transactions), advertiser invoices, and the brand's lists (advertiser statuses, the
 * advertiser's own fields, the offer categories, what advertisers see and the invoice settings). Every name, status, field and category
 * is the brand's own: the ones shown at first are examples.
 */
import { Loader2, Plus, Save, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { LeadDistributionsCard } from '@/components/admin/lead-distributions';
import { LeadReportCard } from '@/components/admin/lead-report';
import { LeadSettingsCard } from '@/components/admin/lead-settings';
import { LeadsTab } from '@/components/admin/leads-tab';
import { NetworkInvoices } from '@/components/admin/network-invoices';
import {
  type AdvertiserInvoiceSettings,
  AdvertiserPortalSettings,
  type AdvertiserSees,
} from '@/components/admin/network-portal-settings';
import { NetworkRequests } from '@/components/admin/network-requests';
import {
  api,
  cents,
  EVENT_LABEL,
  type Field,
  money,
  OfferBadge,
  RESULT_LABEL,
  type Status,
  StatusBadge,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

interface Overview {
  currency: string;
  statuses: Status[];
  fields: Field[];
  advertiserSees: AdvertiserSees;
  invoiceSettings: AdvertiserInvoiceSettings;
  pendingRequests: number;
  categories: { id: string; name: string; sortOrder: number; offers: number }[];
  advertisers: {
    id: string;
    name: string;
    companyName: string | null;
    status: string;
    offers: number;
    contact: { name: string; email: string | null } | null;
    dailyCap: number | null;
    monthlyCap: number | null;
    monthlyBudget: number | null;
  }[];
  offers: {
    id: string;
    name: string;
    status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
    visibility: 'PUBLIC' | 'PRIVATE';
    advertiser: { id: string; name: string };
    category: { id: string; name: string } | null;
    countries: string[];
    goals: number;
    partnersLetIn: number;
  }[];
}

interface Results {
  currency: string;
  totals: Totals;
  rows: {
    id: string;
    occurredAt: string;
    status: string;
    note: string | null;
    offer: { id: string; name: string };
    goal: { key: string; name: string };
    advertiser: { id: string; name: string };
    partner: { id: string; referralCode: string; name: string };
    eventType: string;
    trader: string | null;
    advertiserCents: number;
    partnerCents: number;
    overrideCents: number;
    marginCents: number;
    reversed: boolean;
    invoice: { id: string; number: string } | null;
  }[];
}

export default function NetworkPage() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('network.manage') ?? false;
  const canDecide = user?.permissions?.includes('network.applications') ?? false;
  const canBill = user?.permissions?.includes('network.billing') ?? false;
  const seesLeads = user?.permissions?.includes('leads.view') ?? false;
  const managesLeads = user?.permissions?.includes('leads.manage') ?? false;
  const [data, setData] = useState<Overview | null>(null);
  const [tab, setTab] = useState(() =>
    typeof window === 'undefined'
      ? 'advertisers'
      : (new URLSearchParams(window.location.search).get('tab') ?? 'advertisers'),
  );
  const load = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/admin/network'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Network</h1>
        <p className="text-sm text-muted-foreground">
          Advertisers, their offers and goals, and what every result paid: what the advertiser pays, what the
          partner gets and the margin. Partners only ever see their own payout.
        </p>
      </div>
      {!data ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex h-auto flex-wrap">
            <TabsTrigger value="advertisers">Advertisers</TabsTrigger>
            <TabsTrigger value="offers">Offers</TabsTrigger>
            <TabsTrigger value="requests">
              Partner requests
              {data.pendingRequests > 0 && (
                <Badge className="ml-2" data-testid="pending-requests">
                  {data.pendingRequests}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="results">Results and margin</TabsTrigger>
            <TabsTrigger value="invoices">Invoices</TabsTrigger>
            {seesLeads && <TabsTrigger value="leads">Leads</TabsTrigger>}
            <TabsTrigger value="settings">Lists</TabsTrigger>
          </TabsList>
          <TabsContent value="advertisers">
            <Advertisers data={data} canManage={canManage} />
          </TabsContent>
          <TabsContent value="offers">
            <Offers data={data} canManage={canManage} />
          </TabsContent>
          <TabsContent value="requests">
            <NetworkRequests canDecide={canDecide} onChanged={load} />
          </TabsContent>
          <TabsContent value="results">
            <ResultsTab data={data} />
          </TabsContent>
          <TabsContent value="invoices">
            <NetworkInvoices advertisers={data.advertisers} canBill={canBill} />
          </TabsContent>
          {seesLeads && (
            <TabsContent value="leads">
              <div className="space-y-6">
                <LeadsTab canManage={managesLeads} />
                <LeadReportCard />
                <LeadDistributionsCard />
              </div>
            </TabsContent>
          )}
          <TabsContent value="settings" className="space-y-6">
            <Lists data={data} canManage={canManage} onSaved={load} />
            <AdvertiserPortalSettings
              sees={data.advertiserSees}
              invoices={data.invoiceSettings}
              canManage={canManage}
              onSaved={load}
            />
            {seesLeads && <LeadSettingsCard canManage={managesLeads} />}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function Advertisers({ data, canManage }: { data: Overview; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [status, setStatus] = useState(data.statuses[0]?.key ?? '');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ advertiser: { id: string } }>('/api/admin/network/advertisers', {
        method: 'POST',
        json: { name, status, customFields: {} },
      });
      window.location.href = `/admin/network/advertisers/${r.advertiser.id}`;
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>Advertisers</CardTitle>
          <CardDescription>
            Companies whose offers partners promote. Open one for its contacts, fields, caps and connection.
          </CardDescription>
        </div>
        {canManage && (
          <Button onClick={() => setOpen(true)} data-testid="add-advertiser">
            <Plus className="mr-1 h-4 w-4" /> Add advertiser
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {data.advertisers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No advertisers yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Advertiser</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Main contact</th>
                  <th className="py-2 pr-3">Offers</th>
                  <th className="py-2 pr-3">Caps</th>
                </tr>
              </thead>
              <tbody>
                {data.advertisers.map((a) => (
                  <tr key={a.id} className="border-t">
                    <td className="py-2 pr-3">
                      <Link
                        className="font-medium underline-offset-2 hover:underline"
                        href={`/admin/network/advertisers/${a.id}`}
                      >
                        {a.name}
                      </Link>
                      {a.companyName && <div className="text-xs text-muted-foreground">{a.companyName}</div>}
                    </td>
                    <td className="py-2 pr-3">
                      <StatusBadge status={a.status} statuses={data.statuses} />
                    </td>
                    <td className="py-2 pr-3">
                      {a.contact ? `${a.contact.name}${a.contact.email ? ` · ${a.contact.email}` : ''}` : '—'}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{a.offers}</td>
                    <td className="py-2 pr-3 text-xs text-muted-foreground">
                      {[
                        a.dailyCap != null && `${a.dailyCap}/day`,
                        a.monthlyCap != null && `${a.monthlyCap}/month`,
                        a.monthlyBudget != null && `${money(a.monthlyBudget, data.currency)}/month`,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'None'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>Add advertiser</DialogTitle>
            <DialogDescription>
              You add contacts, fields, caps and the connection on its page.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor="adv-name">Name</Label>
              <Input id="adv-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label>Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger aria-label="Status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.statuses.map((s) => (
                    <SelectItem key={s.key} value={s.key}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={create} disabled={busy || !name.trim()}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Offers({ data, canManage }: { data: Overview; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [advertiserId, setAdvertiserId] = useState(data.advertisers[0]?.id ?? '');
  const [categoryId, setCategoryId] = useState('none');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<{ offer: { id: string } }>('/api/admin/network/offers', {
        method: 'POST',
        json: {
          name,
          advertiserId,
          categoryId: categoryId === 'none' ? null : categoryId,
          status: 'PAUSED',
          visibility: 'PUBLIC',
        },
      });
      window.location.href = `/admin/network/offers/${r.offer.id}`;
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle>Offers</CardTitle>
          <CardDescription>
            What advertisers sell. Each has landing pages per language, a link pattern, countries, caps and
            goals with their own payouts.
          </CardDescription>
        </div>
        {canManage && (
          <Button onClick={() => setOpen(true)} disabled={!data.advertisers.length} data-testid="add-offer">
            <Plus className="mr-1 h-4 w-4" /> Add offer
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {data.offers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No offers yet{data.advertisers.length ? '.' : ': add an advertiser first.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Offer</th>
                  <th className="py-2 pr-3">Advertiser</th>
                  <th className="py-2 pr-3">Category</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Goals</th>
                  <th className="py-2 pr-3">Countries</th>
                </tr>
              </thead>
              <tbody>
                {data.offers.map((o) => (
                  <tr key={o.id} className="border-t">
                    <td className="py-2 pr-3">
                      <Link
                        className="font-medium underline-offset-2 hover:underline"
                        href={`/admin/network/offers/${o.id}`}
                      >
                        {o.name}
                      </Link>
                      {o.visibility === 'PRIVATE' && (
                        <Badge variant="outline" className="ml-2">
                          Private · {o.partnersLetIn}
                        </Badge>
                      )}
                    </td>
                    <td className="py-2 pr-3">{o.advertiser.name}</td>
                    <td className="py-2 pr-3">{o.category?.name ?? '—'}</td>
                    <td className="py-2 pr-3">
                      <OfferBadge status={o.status} />
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{o.goals}</td>
                    <td className="py-2 pr-3 text-xs">
                      {o.countries.length ? o.countries.join(', ') : 'All'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>Add offer</DialogTitle>
            <DialogDescription>
              It starts paused. You add its landing pages and goals on its page.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1">
              <Label htmlFor="offer-name">Name</Label>
              <Input id="offer-name" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label>Advertiser</Label>
              <Select value={advertiserId} onValueChange={setAdvertiserId}>
                <SelectTrigger aria-label="Advertiser">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.advertisers.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label>Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger aria-label="Category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No category</SelectItem>
                  {data.categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={create} disabled={busy || !name.trim() || !advertiserId}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function ResultsTab({ data }: { data: Overview }) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [offerId, setOfferId] = useState('all');
  const [advertiserId, setAdvertiserId] = useState('all');
  const [status, setStatus] = useState('all');
  const [billed, setBilled] = useState('all');
  const [partner, setPartner] = useState('');
  const [res, setRes] = useState<Results | null>(null);
  const query = new URLSearchParams({
    from,
    to,
    ...(offerId !== 'all' && { offerId }),
    ...(advertiserId !== 'all' && { advertiserId }),
    ...(status !== 'all' && { status }),
    ...(billed !== 'all' && { billed }),
    ...(partner.trim() && { partner: partner.trim() }),
  }).toString();
  const load = useCallback(async () => {
    try {
      setRes(await api<Results>(`/api/admin/network/conversions?${query}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [query]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Results and margin</CardTitle>
        <CardDescription>
          The network transactions. Every result: what the advertiser pays = what the partner gets + what
          their masters get + the margin. Refunds take back the same share of each. Results over a cap or not
          taken pay and charge nothing.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1">
            <Label htmlFor="r-from">From</Label>
            <Input id="r-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="r-to">To</Label>
            <Input id="r-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="grid min-w-48 gap-1">
            <Label>Offer</Label>
            <Select value={offerId} onValueChange={setOfferId}>
              <SelectTrigger aria-label="Offer">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All offers</SelectItem>
                {data.offers.map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {o.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-48 gap-1">
            <Label>Advertiser</Label>
            <Select value={advertiserId} onValueChange={setAdvertiserId}>
              <SelectTrigger aria-label="Results advertiser">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All advertisers</SelectItem>
                {data.advertisers.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-40 gap-1">
            <Label>Result</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger aria-label="Result status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every result</SelectItem>
                {Object.entries(RESULT_LABEL).map(([k, v]) => (
                  <SelectItem key={k} value={k}>
                    {v}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-40 gap-1">
            <Label>Invoiced</Label>
            <Select value={billed} onValueChange={setBilled}>
              <SelectTrigger aria-label="Invoiced">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Billed or not</SelectItem>
                <SelectItem value="yes">Billed</SelectItem>
                <SelectItem value="no">Not billed yet</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="r-partner">Partner code</Label>
            <Input
              id="r-partner"
              className="w-36"
              value={partner}
              onChange={(e) => setPartner(e.target.value)}
            />
          </div>
          <Button asChild variant="outline">
            <a href={`/api/admin/network/conversions?${query}&format=csv`} data-testid="results-csv">
              Download CSV
            </a>
          </Button>
        </div>
        {!res ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <>
            <TotalsRow totals={res.totals} currency={res.currency} />
            {res.rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">No results in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="network-results">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-3">When</th>
                      <th className="py-2 pr-3">Offer · goal</th>
                      <th className="py-2 pr-3">Partner</th>
                      <th className="py-2 pr-3">Result</th>
                      <th className="py-2 pr-3 text-right">Advertiser pays</th>
                      <th className="py-2 pr-3 text-right">Partner</th>
                      <th className="py-2 pr-3 text-right">Masters</th>
                      <th className="py-2 pr-3 text-right">Margin</th>
                      <th className="py-2 pr-3">Invoice</th>
                    </tr>
                  </thead>
                  <tbody>
                    {res.rows.map((r) => (
                      <tr key={r.id} className="border-t align-top">
                        <td className="py-2 pr-3 whitespace-nowrap">{r.occurredAt.slice(0, 10)}</td>
                        <td className="py-2 pr-3">
                          {r.offer.name}
                          <div className="text-xs text-muted-foreground">
                            {r.goal.name} · {EVENT_LABEL[r.eventType] ?? r.eventType}
                          </div>
                        </td>
                        <td className="py-2 pr-3">
                          {r.partner.name}
                          <div className="text-xs text-muted-foreground">{r.partner.referralCode}</div>
                        </td>
                        <td className="py-2 pr-3">
                          <Badge variant={r.status === 'APPROVED' ? 'default' : 'secondary'}>
                            {RESULT_LABEL[r.status] ?? r.status}
                          </Badge>
                          {r.note && <div className="mt-1 text-xs text-muted-foreground">{r.note}</div>}
                          {r.reversed && r.status === 'APPROVED' && (
                            <div className="mt-1 text-xs text-muted-foreground">Partly refunded</div>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {cents(r.advertiserCents, res.currency)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {cents(r.partnerCents, res.currency)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {cents(r.overrideCents, res.currency)}
                        </td>
                        <td className="py-2 pr-3 text-right font-medium tabular-nums">
                          {cents(r.marginCents, res.currency)}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap text-xs">{r.invoice?.number ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Lists({ data, canManage, onSaved }: { data: Overview; canManage: boolean; onSaved: () => void }) {
  const [statuses, setStatuses] = useState<Status[]>(data.statuses);
  const [fields, setFields] = useState<Field[]>(data.fields);
  const [busy, setBusy] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      await api('/api/admin/network/settings', {
        method: 'PUT',
        json: {
          advertiserStatuses: statuses,
          advertiserFields: fields.map((f) => ({
            key: f.key,
            label: f.label,
            type: f.type,
            required: f.required,
            ...(f.type === 'select' && { options: f.options ?? [] }),
          })),
        },
      });
      toast.success('Lists saved');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const addCategory = async () => {
    try {
      await api('/api/admin/network/categories', {
        method: 'POST',
        json: { name: newCategory, sortOrder: data.categories.length },
      });
      setNewCategory('');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const renameCategory = async (id: string, name: string, sortOrder: number) => {
    try {
      await api(`/api/admin/network/categories/${id}`, { method: 'PATCH', json: { name, sortOrder } });
      toast.success('Category saved');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const removeCategory = async (id: string) => {
    try {
      await api(`/api/admin/network/categories/${id}`, { method: 'DELETE' });
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const keyOf = (label: string) =>
    label
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^(\d)/, 'f_$1')
      .slice(0, 40) || 'field';

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Advertiser statuses</CardTitle>
          <CardDescription>
            Your own names. Advertisers in a status that may send results are paid and charged; in other
            statuses their results are not taken.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {statuses.map((s, i) => (
            <div key={s.key} className="flex flex-wrap items-center gap-2" data-testid={`status-${s.key}`}>
              <Input
                aria-label={`Status ${i + 1} name`}
                className="min-w-0 flex-1"
                value={s.label}
                disabled={!canManage}
                onChange={(e) =>
                  setStatuses(statuses.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
                }
              />
              <code className="text-xs text-muted-foreground">{s.key}</code>
              <span className="flex items-center gap-1 text-xs">
                <Switch
                  aria-label={`${s.label} may send results`}
                  checked={s.active}
                  disabled={!canManage}
                  onCheckedChange={(v) =>
                    setStatuses(statuses.map((x, j) => (j === i ? { ...x, active: v } : x)))
                  }
                />
                Sends results
              </span>
              {canManage && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${s.label}`}
                  onClick={() => setStatuses(statuses.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                let key = 'status';
                for (let k = 2; statuses.some((s) => s.key === key); k++) key = `status_${k}`;
                setStatuses([...statuses, { key, label: 'New status', active: false }]);
              }}
            >
              <Plus className="mr-1 h-4 w-4" /> Add status
            </Button>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Advertiser fields</CardTitle>
          <CardDescription>
            Your own fields on every advertiser, such as a tax ID or payment terms.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {fields.length === 0 && <p className="text-sm text-muted-foreground">No fields yet.</p>}
          {fields.map((f, i) => (
            <div
              key={f.key}
              className="grid gap-2 rounded-md border p-2 sm:grid-cols-[1fr_auto_auto_auto]"
              data-testid={`field-${f.key}`}
            >
              <Input
                aria-label={`Field ${i + 1} name`}
                className="min-w-0"
                value={f.label}
                disabled={!canManage}
                onChange={(e) =>
                  setFields(fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
                }
              />
              <Select
                value={f.type}
                disabled={!canManage}
                onValueChange={(v) =>
                  setFields(fields.map((x, j) => (j === i ? { ...x, type: v as Field['type'] } : x)))
                }
              >
                <SelectTrigger aria-label={`${f.label} type`} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="text">Text</SelectItem>
                  <SelectItem value="number">Number</SelectItem>
                  <SelectItem value="date">Date</SelectItem>
                  <SelectItem value="select">List</SelectItem>
                </SelectContent>
              </Select>
              <span className="flex items-center gap-1 text-xs">
                <Switch
                  aria-label={`${f.label} required`}
                  checked={f.required}
                  disabled={!canManage}
                  onCheckedChange={(v) =>
                    setFields(fields.map((x, j) => (j === i ? { ...x, required: v } : x)))
                  }
                />
                Required
              </span>
              {canManage && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${f.label}`}
                  onClick={() => setFields(fields.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
              {f.type === 'select' && (
                <Input
                  aria-label={`${f.label} choices`}
                  className="sm:col-span-4"
                  placeholder="Choices, separated by commas"
                  value={(f.options ?? []).join(', ')}
                  disabled={!canManage}
                  onChange={(e) =>
                    setFields(
                      fields.map((x, j) =>
                        j === i
                          ? {
                              ...x,
                              options: e.target.value
                                .split(',')
                                .map((o) => o.trim())
                                .filter(Boolean),
                            }
                          : x,
                      ),
                    )
                  }
                />
              )}
            </div>
          ))}
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                let key = keyOf('New field');
                for (let k = 2; fields.some((f) => f.key === key); k++) key = `new_field_${k}`;
                setFields([...fields, { key, label: 'New field', type: 'text', required: false }]);
              }}
            >
              <Plus className="mr-1 h-4 w-4" /> Add field
            </Button>
          )}
        </CardContent>
      </Card>

      {canManage && (
        <div className="lg:col-span-2">
          <Button onClick={save} disabled={busy} data-testid="save-lists">
            {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}{' '}
            Save statuses and fields
          </Button>
        </div>
      )}

      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Offer categories</CardTitle>
          <CardDescription>
            Your list of verticals, for sorting offers (and, in the portal, for partners to browse).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {data.categories.length === 0 && (
            <p className="text-sm text-muted-foreground">No categories yet.</p>
          )}
          {data.categories.map((c) => (
            <CategoryRow
              key={c.id}
              category={c}
              canManage={canManage}
              onSave={(name) => renameCategory(c.id, name, c.sortOrder)}
              onRemove={() => removeCategory(c.id)}
            />
          ))}
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Input
                aria-label="New category"
                className="max-w-xs"
                placeholder="e.g. Prop trading"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
              />
              <Button variant="outline" onClick={addCategory} disabled={!newCategory.trim()}>
                <Plus className="mr-1 h-4 w-4" /> Add category
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function CategoryRow({
  category,
  canManage,
  onSave,
  onRemove,
}: {
  category: { id: string; name: string; offers: number };
  canManage: boolean;
  onSave: (name: string) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(category.name);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="category-row">
      <Input
        aria-label={`Category ${category.name}`}
        className="max-w-xs"
        value={name}
        disabled={!canManage}
        onChange={(e) => setName(e.target.value)}
      />
      <span className="text-xs text-muted-foreground">
        {category.offers} offer{category.offers === 1 ? '' : 's'}
      </span>
      {canManage && name.trim() && name !== category.name && (
        <Button size="sm" variant="outline" onClick={() => onSave(name)}>
          Save
        </Button>
      )}
      {canManage && (
        <Button size="icon" variant="ghost" aria-label={`Remove ${category.name}`} onClick={onRemove}>
          <Trash2 className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
