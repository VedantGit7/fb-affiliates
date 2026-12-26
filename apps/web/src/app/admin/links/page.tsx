'use client';

/**
 * Links & domains (P2 step 2.9, smart links P3 step 3.7): the brand's tracking domain and website and the hosts links may
 * land on; the landing-page catalogue partners pick from (MKT-4, TRK-10); brand UTM templates
 * (BEY-8); and partners' own tracking domains (BEY-9).
 */
import { LANGUAGES, UTM_FIELDS, type UtmField } from '@fb/shared/marketing';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { SmartLinksCard } from '@/components/smart-links';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

interface LandingPage {
  id: string;
  name: string;
  url: string;
  description: string | null;
  language: string | null;
  countries: string[];
  productId: string | null;
  product: { name: string } | null;
  isActive: boolean;
  sortOrder: number;
  _count: { creatives: number; smartTargets: number };
}
interface Data {
  settings: {
    trackingDomain: string | null;
    landingUrl: string | null;
    allowedRedirectHosts: string[];
    partnerDomainsEnabled: boolean;
    trackerUrl: string;
    effectiveLandingUrl: string;
  };
  allowedHosts: string[];
  landingPages: LandingPage[];
  utmTemplates: ({ id: string; name: string } & Record<UtmField, string | null>)[];
  products: { id: string; name: string }[];
  partnerDomains: {
    id: string;
    domain: string;
    status: 'PENDING' | 'ACTIVE' | 'DISABLED';
    lastCheckAt: string | null;
    lastError: string | null;
    verifiedAt: string | null;
    partner: { id: string; code: string; name: string; email: string };
    record: { name: string; value: string };
  }[];
}

const STATUS = {
  PENDING: { label: 'Waiting for DNS', variant: 'secondary' },
  ACTIVE: { label: 'Active', variant: 'default' },
  DISABLED: { label: 'Off', variant: 'destructive' },
} as const;

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong');
  return json;
}

export default function AdminLinksPage() {
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => {
    const res = await fetch('/api/admin/links');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not load the link settings');
    setData(body);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">Links & domains</h1>
        <p className="text-sm text-muted-foreground">
          Where partners’ links go, the pages they can choose from, smart links, UTM templates, and partners’
          own domains.
        </p>
      </div>
      <SettingsCard data={data} onSaved={load} />
      <LandingPagesCard data={data} onChange={load} />
      <SmartLinksCard
        base="/api/admin/links/smart"
        pages={data.landingPages}
        website={data.settings.effectiveLandingUrl}
        onEdited={load}
      />
      <UtmCard data={data} onChange={load} />
      <DomainsCard data={data} onChange={load} />
    </div>
  );
}

function SettingsCard({ data, onSaved }: { data: Data; onSaved: () => void }) {
  const s = data.settings;
  const [domain, setDomain] = useState(s.trackingDomain ?? '');
  const [website, setWebsite] = useState(s.landingUrl ?? '');
  const [hosts, setHosts] = useState(s.allowedRedirectHosts.join('\n'));
  const [own, setOwn] = useState(s.partnerDomainsEnabled);
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await send('/api/admin/links/settings', 'PUT', {
        trackingDomain: domain.trim() || null,
        landingUrl: website.trim() || null,
        allowedRedirectHosts: hosts
          .split(/[\s,]+/)
          .map((h) => h.trim())
          .filter(Boolean),
        partnerDomainsEnabled: own,
      });
      toast.success('Link settings saved. The tracker uses them within a minute.');
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Tracking and landing</CardTitle>
        <CardDescription>
          Links are <span className="font-mono">{s.trackerUrl}/r/…</span> and go to{' '}
          <span className="font-mono break-all">{s.effectiveLandingUrl}</span> unless a page is chosen.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="ls-domain">Tracking domain</Label>
              <Input
                id="ls-domain"
                placeholder="go.fundedbeyond.com"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Point it at the tracker. Empty: the tracker’s own address.
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ls-website">Website (default landing page)</Label>
              <Input
                id="ls-website"
                placeholder="https://fundedbeyond.com"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ls-hosts">Other hosts links may land on (one per line)</Label>
            <Textarea
              id="ls-hosts"
              rows={3}
              className="font-mono text-xs"
              placeholder={'*.fundedbeyond.com\nblog.example.com'}
              value={hosts}
              onChange={(e) => setHosts(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Allowed now: {data.allowedHosts.join(', ') || 'none'} (the website and the trading platform’s
              sign-up pages always are). *.domain allows its subdomains.
            </p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={own} onCheckedChange={setOwn} />
            Partners may use their own tracking domain
          </label>
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

type PageForm = {
  name: string;
  url: string;
  description: string;
  language: string;
  countries: string;
  productId: string;
  sortOrder: string;
  isActive: boolean;
};

function LandingPagesCard({ data, onChange }: { data: Data; onChange: () => void }) {
  const [editing, setEditing] = useState<LandingPage | 'new' | null>(null);

  async function setActive(p: LandingPage, isActive: boolean) {
    try {
      await send(`/api/admin/links/landing-pages/${p.id}`, 'PATCH', { isActive });
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  async function remove(p: LandingPage) {
    const smart = p._count.smartTargets
      ? ' Smart links that use it will send its visitors to their other pages.'
      : '';
    if (!window.confirm(`Remove “${p.name}”? Creatives that use it will go to the website.${smart}`)) return;
    try {
      await send(`/api/admin/links/landing-pages/${p.id}`, 'DELETE');
      toast.success('Landing page removed');
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base">Landing pages</CardTitle>
          <CardDescription>
            Pages partners can pick in the link builder, per language, country or product.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => setEditing('new')}>
          <Plus className="mr-1 h-4 w-4" /> Add page
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {data.landingPages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No landing pages yet. Partners can still type an address.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Page</TableHead>
                <TableHead>For</TableHead>
                <TableHead>Shown</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.landingPages.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="min-w-48 whitespace-normal">
                    <div className="font-medium">{p.name}</div>
                    <div className="break-all text-xs text-muted-foreground">{p.url}</div>
                    {p._count.creatives > 0 && (
                      <div className="text-xs text-muted-foreground">
                        Used by {p._count.creatives} creative{p._count.creatives === 1 ? '' : 's'}
                      </div>
                    )}
                    {p._count.smartTargets > 0 && (
                      <div className="text-xs text-muted-foreground">
                        In {p._count.smartTargets} smart link rule{p._count.smartTargets === 1 ? '' : 's'}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal text-sm">
                    {[
                      p.language ? (LANGUAGES[p.language] ?? p.language) : null,
                      p.countries.length ? p.countries.join(', ') : null,
                      p.product?.name,
                    ]
                      .filter(Boolean)
                      .join(' · ') || <span className="text-muted-foreground">Everyone</span>}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={p.isActive}
                      onCheckedChange={(on) => setActive(p, on)}
                      aria-label={`Show ${p.name} to partners`}
                    />
                    <div className="mt-1 flex gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditing(p)}
                        aria-label={`Edit ${p.name}`}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => remove(p)}
                        aria-label={`Remove ${p.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {editing && (
        <PageDialog
          page={editing === 'new' ? null : editing}
          products={data.products}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      )}
    </Card>
  );
}

function PageDialog({
  page,
  products,
  onClose,
  onSaved,
}: {
  page: LandingPage | null;
  products: Data['products'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<PageForm>({
    name: page?.name ?? '',
    url: page?.url ?? '',
    description: page?.description ?? '',
    language: page?.language ?? '',
    countries: page?.countries.join(', ') ?? '',
    productId: page?.productId ?? '',
    sortOrder: String(page?.sortOrder ?? 0),
    isActive: page?.isActive ?? true,
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof PageForm) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = {
        ...f,
        countries: f.countries
          .split(/[\s,]+/)
          .map((c) => c.trim())
          .filter(Boolean),
        sortOrder: Number.parseInt(f.sortOrder, 10) || 0,
      };
      await send(
        page ? `/api/admin/links/landing-pages/${page.id}` : '/api/admin/links/landing-pages',
        page ? 'PATCH' : 'POST',
        body,
      );
      toast.success(page ? 'Landing page saved' : 'Landing page added');
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const select = 'h-9 w-full rounded-md border bg-background px-3 text-sm';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{page ? 'Edit landing page' : 'Add a landing page'}</DialogTitle>
          <DialogDescription>The address must be on the website or another allowed host.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor="lp-name">Name</Label>
            <Input id="lp-name" required maxLength={120} value={f.name} onChange={set('name')} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lp-url">Address</Label>
            <Input
              id="lp-url"
              required
              placeholder="https://fundedbeyond.com/challenges"
              maxLength={2048}
              value={f.url}
              onChange={set('url')}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="lp-desc">Description (optional)</Label>
            <Input id="lp-desc" maxLength={500} value={f.description} onChange={set('description')} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="lp-lang">Language</Label>
              <select id="lp-lang" className={select} value={f.language} onChange={set('language')}>
                <option value="">Any</option>
                {Object.entries(LANGUAGES).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="lp-countries">Countries (empty = all)</Label>
              <Input id="lp-countries" placeholder="GB, DE" value={f.countries} onChange={set('countries')} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="lp-product">Product</Label>
              <select id="lp-product" className={select} value={f.productId} onChange={set('productId')}>
                <option value="">None</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="lp-order">Order in the list</Label>
              <Input
                id="lp-order"
                type="number"
                min={0}
                max={9999}
                value={f.sortOrder}
                onChange={set('sortOrder')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UtmCard({ data, onChange }: { data: Data; onChange: () => void }) {
  const blank = { name: '', source: '', medium: '', campaign: '', term: '', content: '' };
  const [f, setF] = useState(blank);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await send('/api/admin/links/utm-templates', 'POST', f);
      toast.success('Template added');
      setF(blank);
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  async function remove(id: string) {
    try {
      await send(`/api/admin/links/utm-templates/${id}`, 'DELETE');
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">UTM templates</CardTitle>
        <CardDescription>
          Offered to every partner in the link builder. Values can use {'{campaign}'}, {'{s1}'}–{'{s5}'} and{' '}
          {'{partner}'} (the partner’s code).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {data.utmTemplates.length > 0 && (
          <ul className="divide-y rounded-md border text-sm">
            {data.utmTemplates.map((t) => (
              <li key={t.id} className="flex items-start justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="font-medium">{t.name}</div>
                  <div className="break-all font-mono text-xs text-muted-foreground">
                    {UTM_FIELDS.filter((k) => t[k])
                      .map((k) => `utm_${k}=${t[k]}`)
                      .join('  ')}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => remove(t.id)}
                  aria-label={`Remove ${t.name}`}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={add} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="utm-name">Name</Label>
              <Input
                id="utm-name"
                maxLength={80}
                value={f.name}
                onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))}
              />
            </div>
            {UTM_FIELDS.map((k) => (
              <div key={k} className="grid gap-1.5">
                <Label htmlFor={`utm-${k}`}>utm_{k}</Label>
                <Input
                  id={`utm-${k}`}
                  maxLength={255}
                  value={f[k]}
                  onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <Button type="submit" size="sm" disabled={!f.name.trim()}>
            <Plus className="mr-1 h-4 w-4" /> Add template
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function DomainsCard({ data, onChange }: { data: Data; onChange: () => void }) {
  async function act(id: string, action: string) {
    try {
      const r = await send(`/api/admin/links/domains/${id}`, 'PATCH', { action });
      if (r.error) toast.warning(r.error);
      else
        toast.success(
          `Domain ${r.status === 'ACTIVE' ? 'active' : r.status === 'DISABLED' ? 'turned off' : 'updated'}`,
        );
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  async function remove(id: string, domain: string) {
    if (!window.confirm(`Remove ${domain}? Links on it stop working.`)) return;
    try {
      await send(`/api/admin/links/domains/${id}`, 'DELETE');
      onChange();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Partners’ own domains</CardTitle>
        <CardDescription>
          {data.settings.partnerDomainsEnabled
            ? 'Partners prove they own a domain with a DNS TXT record; then the tracker answers on it.'
            : 'Off: turn on “Partners may use their own tracking domain” above to offer it.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {data.partnerDomains.length === 0 ? (
          <p className="text-sm text-muted-foreground">No partner domains.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Domain</TableHead>
                <TableHead>Partner</TableHead>
                <TableHead>State</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.partnerDomains.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="whitespace-normal">
                    <div className="break-all font-mono text-sm">{d.domain}</div>
                    <div className="break-all text-xs text-muted-foreground" title="TXT record">
                      {d.record.name}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-normal text-sm">
                    <div>{d.partner.name}</div>
                    <div className="text-xs text-muted-foreground">{d.partner.code}</div>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <Badge variant={STATUS[d.status].variant}>{STATUS[d.status].label}</Badge>
                    {d.lastError && d.status !== 'DISABLED' && (
                      <div className="mt-1 max-w-56 text-xs text-muted-foreground">{d.lastError}</div>
                    )}
                    {d.lastCheckAt && (
                      <div className="text-xs text-muted-foreground">
                        Checked {new Date(d.lastCheckAt).toLocaleString()}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {d.status === 'PENDING' && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => act(d.id, 'check')}>
                            Check
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => act(d.id, 'activate')}>
                            Activate
                          </Button>
                        </>
                      )}
                      {d.status !== 'DISABLED' ? (
                        <Button size="sm" variant="outline" onClick={() => act(d.id, 'disable')}>
                          Turn off
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => act(d.id, 'enable')}>
                          Allow again
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => remove(d.id, d.domain)}
                        aria-label={`Remove ${d.domain}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
