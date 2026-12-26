'use client';

/**
 * An offer's leads (LEAD-1, LEAD-2, LEAD-4): whether it takes leads and on what rules, and how they
 * are forwarded to the advertiser. The advertiser's key is write-only: once saved it is only shown
 * as set. Every value here is the offer's own and can change.
 */
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

type Texts = Record<string, string>;
interface Mapping {
  to: string;
  from?: string;
  value?: string;
}
interface Product {
  enabled: boolean;
  countries: string[];
  phoneRules: { country: string; prefixes: string[]; minDigits: number; maxDigits: number }[];
  alsoRequired: string[];
  duplicate: { match: string; days: number; across: string };
  dailyCap: number | null;
  monthlyCap: number | null;
  partnerDailyCap: number | null;
  partnerMonthlyCap: number | null;
  forward: boolean;
  method: string;
  url: string | null;
  format: string;
  mapping: Mapping[];
  headers: { name: string; value: string }[];
  auth: {
    type: string;
    header?: string;
    prefix?: string;
    issuer?: string;
    audience?: string;
    ttlSeconds?: number;
  };
  answer: { okPath?: string; okValues?: string[]; idPath?: string; reasonPath?: string };
  schedule: { mode: string; timeZone: string; windows: { days: number[]; from: string; to: string }[] };
  retries: { attempts: number; minutes: number[] };
  idempotent: boolean;
  timeoutSeconds: number;
  statusMap: { theirs: string; ours: string }[];
  hasAuthSecret: boolean;
  hasStatusSecret: boolean;
  statusUrl: string;
  exists: boolean;
  distributionId: string | null;
}
interface Loaded {
  product: Product;
  fields: { key: string; label: Texts; required: boolean }[];
  statuses: { key: string; label: Texts }[];
  consent: { version: number } | null;
  offerCountries: string[];
  counts: Record<string, number>;
  distributions: { id: string; name: string }[];
  canManage: boolean;
}

const MACROS = [
  'lead_id',
  'phone_e164',
  'partner_id',
  'offer_id',
  'consent_at',
  'consent_text',
  'received_at',
  'sub1',
  'sub2',
  'sub3',
  'sub4',
  'sub5',
];
const DUP: Record<string, string> = {
  off: 'Nothing: every lead is new',
  email: 'The same email',
  phone: 'The same phone',
  either: 'The same email or the same phone',
  both: 'The same email and the same phone',
};
/** What the form sends: the rest of the answer (secrets as set or not, the status address) is only shown */
const SENT = [
  'enabled',
  'countries',
  'phoneRules',
  'alsoRequired',
  'duplicate',
  'dailyCap',
  'monthlyCap',
  'partnerDailyCap',
  'partnerMonthlyCap',
  'forward',
  'method',
  'url',
  'format',
  'mapping',
  'headers',
  'auth',
  'answer',
  'schedule',
  'retries',
  'idempotent',
  'timeoutSeconds',
  'statusMap',
  'distributionId',
] as const satisfies readonly (keyof Product)[];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const list = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s));

export function OfferLeadsCard({ offerId }: { offerId: string }) {
  const [d, setD] = useState<Loaded | null>(null);
  const [p, setP] = useState<Product | null>(null);
  const [secret, setSecret] = useState<string | null | undefined>(undefined);
  const [shownSecret, setShownSecret] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await api<Loaded>(`/api/admin/network/offers/${offerId}/leads`);
      setD(r);
      setP(r.product);
      setSecret(undefined);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [offerId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!d || !p) return <Skeleton className="h-40 w-full" />;
  const can = d.canManage;
  const set = (v: Partial<Product>) => setP({ ...p, ...v });

  async function save() {
    if (!p) return;
    setSaving(true);
    try {
      const body = Object.fromEntries(SENT.map((k) => [k, p[k]]));
      await api(`/api/admin/network/offers/${offerId}/leads`, {
        method: 'PUT',
        json: { ...body, url: p.url?.trim() || null, ...(secret !== undefined && { authSecret: secret }) },
      });
      toast.success('Lead settings of the offer saved');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function newStatusSecret() {
    try {
      const r = await api<{ secret: string }>(`/api/admin/network/offers/${offerId}/leads/status-secret`, {
        method: 'POST',
      });
      setShownSecret(r.secret);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  async function showPreview() {
    try {
      const r = await api<{ body?: unknown }>(`/api/admin/network/offers/${offerId}/leads/preview`);
      // A JSON body is shown as JSON, not as one escaped string
      if (typeof r.body === 'string')
        try {
          r.body = JSON.parse(r.body);
        } catch {
          /* a form body stays as it is */
        }
      setPreview(JSON.stringify(r, null, 2));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <Card data-testid="offer-leads">
      <CardHeader>
        <CardTitle>Leads</CardTitle>
        <CardDescription>
          Partners who may promote this offer can send it leads with their API key. Leads are checked on these
          rules, kept, and forwarded to the advertiser if you turn that on.
        </CardDescription>
        {Object.keys(d.counts).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {Object.entries(d.counts).map(([k, n]) => (
              <Badge key={k} variant="secondary">
                {k.toLowerCase()}: {n}
              </Badge>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="@container space-y-6 text-sm">
        {!d.consent && (
          <p className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:bg-amber-950 dark:text-amber-100">
            Write the consent wording under Network → Lists first: leads need the visitor’s consent.
          </p>
        )}
        <div className="flex items-center gap-2">
          <Switch
            id="leads-on"
            checked={p.enabled}
            disabled={!can}
            onCheckedChange={(v) => set({ enabled: v })}
          />
          <Label htmlFor="leads-on">This offer takes leads</Label>
        </div>

        <section className="space-y-3">
          <h3 className="font-medium">Rules</h3>
          <div className="space-y-1">
            <Label htmlFor="lead-countries">Countries it takes leads from</Label>
            <Input
              id="lead-countries"
              placeholder={
                d.offerCountries.length
                  ? `Empty: the offer’s (${d.offerCountries.join(', ')})`
                  : 'Empty: every country'
              }
              value={p.countries.join(', ')}
              disabled={!can}
              onChange={(e) => set({ countries: list(e.target.value.toUpperCase()) })}
            />
          </div>
          <div className="space-y-2">
            <Label>Phone rules per country</Label>
            {p.phoneRules.map((r, i) => (
              <div
                key={i}
                className="grid grid-cols-2 gap-2 @2xl:grid-cols-[6rem_1fr_6rem_6rem_auto]"
                data-testid="phone-rule"
              >
                <Input
                  aria-label={`Phone rule ${i + 1} country`}
                  value={r.country}
                  disabled={!can}
                  onChange={(e) =>
                    set({
                      phoneRules: p.phoneRules.map((x, j) =>
                        j === i ? { ...x, country: e.target.value.toUpperCase() } : x,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`Phone rule ${i + 1} prefixes`}
                  placeholder="Prefixes, e.g. 346, 347"
                  value={r.prefixes.join(', ')}
                  disabled={!can}
                  onChange={(e) =>
                    set({
                      phoneRules: p.phoneRules.map((x, j) =>
                        j === i ? { ...x, prefixes: list(e.target.value) } : x,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`Phone rule ${i + 1} fewest digits`}
                  type="number"
                  value={r.minDigits}
                  disabled={!can}
                  onChange={(e) =>
                    set({
                      phoneRules: p.phoneRules.map((x, j) =>
                        j === i ? { ...x, minDigits: Number(e.target.value) } : x,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`Phone rule ${i + 1} most digits`}
                  type="number"
                  value={r.maxDigits}
                  disabled={!can}
                  onChange={(e) =>
                    set({
                      phoneRules: p.phoneRules.map((x, j) =>
                        j === i ? { ...x, maxDigits: Number(e.target.value) } : x,
                      ),
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Remove phone rule"
                  disabled={!can}
                  onClick={() => set({ phoneRules: p.phoneRules.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            {can && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  set({
                    phoneRules: [
                      ...p.phoneRules,
                      { country: '', prefixes: [], minDigits: 11, maxDigits: 12 },
                    ],
                  })
                }
              >
                <Plus className="mr-1 size-4" /> Add phone rule
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              Digits are counted with the country code, without +. A country without a rule takes any
              international number.
            </p>
          </div>
          <div className="space-y-1">
            <Label>Fields this offer needs as well</Label>
            <div className="flex flex-wrap gap-3">
              {d.fields
                .filter((f) => !f.required)
                .map((f) => (
                  <label key={f.key} className="flex items-center gap-2">
                    <Checkbox
                      checked={p.alsoRequired.includes(f.key)}
                      disabled={!can}
                      onCheckedChange={(v) =>
                        set({
                          alsoRequired: v
                            ? [...p.alsoRequired, f.key]
                            : p.alsoRequired.filter((k) => k !== f.key),
                        })
                      }
                    />
                    {f.label.en}
                  </label>
                ))}
            </div>
          </div>
          <div className="grid gap-2 @xl:grid-cols-3">
            <div className="space-y-1">
              <Label>A duplicate is</Label>
              <Select
                value={p.duplicate.match}
                disabled={!can}
                onValueChange={(v) => set({ duplicate: { ...p.duplicate, match: v } })}
              >
                <SelectTrigger aria-label="Duplicate rule">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(DUP).map(([k, l]) => (
                    <SelectItem key={k} value={k}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="dup-days">Within (days)</Label>
              <Input
                id="dup-days"
                type="number"
                value={p.duplicate.days}
                disabled={!can}
                onChange={(e) => set({ duplicate: { ...p.duplicate, days: Number(e.target.value) } })}
              />
            </div>
            <div className="space-y-1">
              <Label>Among the leads of</Label>
              <Select
                value={p.duplicate.across}
                disabled={!can}
                onValueChange={(v) => set({ duplicate: { ...p.duplicate, across: v } })}
              >
                <SelectTrigger aria-label="Duplicates among">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="offer">This offer</SelectItem>
                  <SelectItem value="brand">Every offer</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 @xl:grid-cols-4">
            {(
              [
                ['dailyCap', 'Leads a day'],
                ['monthlyCap', 'Leads a month'],
                ['partnerDailyCap', 'Per partner a day'],
                ['partnerMonthlyCap', 'Per partner a month'],
              ] as const
            ).map(([k, l]) => (
              <div key={k} className="space-y-1">
                <Label htmlFor={`cap-${k}`}>{l}</Label>
                <Input
                  id={`cap-${k}`}
                  type="number"
                  placeholder="No cap"
                  value={p[k] ?? ''}
                  disabled={!can}
                  onChange={(e) => set({ [k]: numOrNull(e.target.value) })}
                />
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-2 border-t pt-4" data-testid="offer-lead-distribution">
          <Label>Who gets this offer’s leads</Label>
          <Select
            value={p.distributionId ?? 'own'}
            disabled={!can}
            onValueChange={(v) => set({ distributionId: v === 'own' ? null : v })}
          >
            <SelectTrigger aria-label="Who gets this offer’s leads">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="own">This offer’s advertiser, by the forwarding below</SelectItem>
              {d.distributions.map((x) => (
                <SelectItem key={x.id} value={x.id}>
                  Advertisers chosen by the distribution “{x.name}”
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {p.distributionId && (
            <p className="text-xs text-muted-foreground">
              Each lead goes to the offer its rules choose, with that offer’s address, format, key, retries
              and statuses. The forwarding below is not used. Distributions are in Network, Leads.
            </p>
          )}
        </section>

        <section className="space-y-3 border-t pt-4">
          <div className="flex items-center gap-2">
            <Switch
              id="leads-forward"
              checked={p.forward}
              disabled={!can}
              onCheckedChange={(v) => set({ forward: v })}
            />
            <Label htmlFor="leads-forward">Forward leads to the advertiser</Label>
          </div>
          <div className="grid grid-cols-3 gap-2 @2xl:grid-cols-[1fr_7rem_8rem_7rem]">
            <div className="col-span-3 space-y-1 @2xl:col-span-1">
              <Label htmlFor="lead-url">Address</Label>
              <Input
                id="lead-url"
                placeholder="https://crm.advertiser.example/api/leads"
                value={p.url ?? ''}
                disabled={!can}
                onChange={(e) => set({ url: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>Method</Label>
              <Select value={p.method} disabled={!can} onValueChange={(v) => set({ method: v })}>
                <SelectTrigger aria-label="Method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {['POST', 'PUT', 'GET'].map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Body</Label>
              <Select
                value={p.format}
                disabled={!can || p.method === 'GET'}
                onValueChange={(v) => set({ format: v })}
              >
                <SelectTrigger aria-label="Body format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="json">JSON</SelectItem>
                  <SelectItem value="form">Form</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="lead-timeout">Wait (s)</Label>
              <Input
                id="lead-timeout"
                type="number"
                value={p.timeoutSeconds}
                disabled={!can}
                onChange={(e) => set({ timeoutSeconds: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>What is sent</Label>
            {p.mapping.map((m, i) => {
              const kind = m.value !== undefined ? 'fixed' : (m.from ?? '');
              return (
                <div
                  key={i}
                  className="grid grid-cols-[1fr_1fr_auto] gap-2 @2xl:grid-cols-[1fr_1fr_1fr_auto]"
                  data-testid="mapping-row"
                >
                  <Input
                    aria-label={`Value ${i + 1} name at the advertiser`}
                    value={m.to}
                    disabled={!can}
                    onChange={(e) =>
                      set({ mapping: p.mapping.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)) })
                    }
                  />
                  <Select
                    value={kind}
                    disabled={!can}
                    onValueChange={(v) =>
                      set({
                        mapping: p.mapping.map((x, j) =>
                          j === i ? (v === 'fixed' ? { to: x.to, value: '' } : { to: x.to, from: v }) : x,
                        ),
                      })
                    }
                  >
                    <SelectTrigger aria-label={`Value ${i + 1} from`}>
                      <SelectValue placeholder="From" />
                    </SelectTrigger>
                    <SelectContent>
                      {d.fields.map((f) => (
                        <SelectItem key={f.key} value={f.key}>
                          Field: {f.label.en}
                        </SelectItem>
                      ))}
                      {MACROS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {k}
                        </SelectItem>
                      ))}
                      <SelectItem value="fixed">A fixed value</SelectItem>
                    </SelectContent>
                  </Select>
                  {m.value !== undefined ? (
                    <Input
                      className="order-last col-span-2 @2xl:order-none @2xl:col-span-1"
                      aria-label={`Value ${i + 1} fixed value`}
                      value={m.value}
                      disabled={!can}
                      onChange={(e) =>
                        set({
                          mapping: p.mapping.map((x, j) =>
                            j === i ? { to: x.to, value: e.target.value } : x,
                          ),
                        })
                      }
                    />
                  ) : (
                    <span className="hidden @2xl:block" />
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove value"
                    disabled={!can}
                    onClick={() => set({ mapping: p.mapping.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              );
            })}
            {can && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => set({ mapping: [...p.mapping, { to: '', from: 'email' }] })}
              >
                <Plus className="mr-1 size-4" /> Add value
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              Dots nest values in JSON (lead.email). Every request also carries the lead’s ID as the
              Idempotency-Key header.
            </p>
          </div>

          <div className="space-y-2">
            <Label>Headers</Label>
            {p.headers.map((h, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <Input
                  aria-label={`Header ${i + 1} name`}
                  value={h.name}
                  disabled={!can}
                  onChange={(e) =>
                    set({ headers: p.headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })
                  }
                />
                <Input
                  aria-label={`Header ${i + 1} value`}
                  value={h.value}
                  disabled={!can}
                  onChange={(e) =>
                    set({ headers: p.headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Remove header"
                  disabled={!can}
                  onClick={() => set({ headers: p.headers.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            {can && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => set({ headers: [...p.headers, { name: '', value: '' }] })}
              >
                <Plus className="mr-1 size-4" /> Add header
              </Button>
            )}
          </div>

          <div className="grid gap-2 @xl:grid-cols-3">
            <div className="space-y-1">
              <Label>Signing in</Label>
              <Select
                value={p.auth.type}
                disabled={!can}
                onValueChange={(v) => set({ auth: { ...p.auth, type: v } })}
              >
                <SelectTrigger aria-label="Signing in">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No key</SelectItem>
                  <SelectItem value="api_key">An API key in a header</SelectItem>
                  <SelectItem value="jwt">A JWT signed with a secret (HS256)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {p.auth.type !== 'none' && (
              <>
                <div className="space-y-1">
                  <Label htmlFor="auth-header">Header</Label>
                  <Input
                    id="auth-header"
                    placeholder="Authorization"
                    value={p.auth.header ?? ''}
                    disabled={!can}
                    onChange={(e) => set({ auth: { ...p.auth, header: e.target.value || undefined } })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="auth-prefix">Before the key</Label>
                  <Input
                    id="auth-prefix"
                    placeholder={p.auth.type === 'jwt' ? 'Bearer ' : 'Empty'}
                    value={p.auth.prefix ?? ''}
                    disabled={!can}
                    onChange={(e) => set({ auth: { ...p.auth, prefix: e.target.value || undefined } })}
                  />
                </div>
                <div className="space-y-1 @xl:col-span-3">
                  <Label htmlFor="auth-secret">{p.auth.type === 'jwt' ? 'JWT secret' : 'API key'}</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="auth-secret"
                      type="password"
                      autoComplete="off"
                      className="max-w-sm"
                      placeholder={
                        p.hasAuthSecret && secret === undefined ? 'Set: type to replace it' : 'Not set'
                      }
                      value={typeof secret === 'string' ? secret : ''}
                      disabled={!can}
                      onChange={(e) => setSecret(e.target.value || undefined)}
                    />
                    {p.hasAuthSecret && secret === undefined && <Badge variant="secondary">Set</Badge>}
                    {p.hasAuthSecret && can && (
                      <Button variant="ghost" size="sm" onClick={() => setSecret(null)}>
                        Remove
                      </Button>
                    )}
                    {secret === null && <span className="text-muted-foreground">Removed when you save</span>}
                  </div>
                  <p className="text-xs text-muted-foreground">Kept encrypted and never shown again.</p>
                </div>
                {p.auth.type === 'jwt' && (
                  <>
                    <div className="space-y-1">
                      <Label htmlFor="jwt-iss">Issuer (iss)</Label>
                      <Input
                        id="jwt-iss"
                        value={p.auth.issuer ?? ''}
                        disabled={!can}
                        onChange={(e) => set({ auth: { ...p.auth, issuer: e.target.value || undefined } })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="jwt-aud">Audience (aud)</Label>
                      <Input
                        id="jwt-aud"
                        value={p.auth.audience ?? ''}
                        disabled={!can}
                        onChange={(e) => set({ auth: { ...p.auth, audience: e.target.value || undefined } })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="jwt-ttl">Valid for (s)</Label>
                      <Input
                        id="jwt-ttl"
                        type="number"
                        placeholder="300"
                        value={p.auth.ttlSeconds ?? ''}
                        disabled={!can}
                        onChange={(e) =>
                          set({
                            auth: {
                              ...p.auth,
                              ttlSeconds: e.target.value ? Number(e.target.value) : undefined,
                            },
                          })
                        }
                      />
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="ans-ok">Taken when the field</Label>
              <Input
                id="ans-ok"
                placeholder="Empty: any 2xx"
                value={p.answer.okPath ?? ''}
                disabled={!can}
                onChange={(e) => set({ answer: { ...p.answer, okPath: e.target.value || undefined } })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ans-values">is one of</Label>
              <Input
                id="ans-values"
                placeholder="accepted, ok"
                value={(p.answer.okValues ?? []).join(', ')}
                disabled={!can}
                onChange={(e) => set({ answer: { ...p.answer, okValues: list(e.target.value) } })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ans-id">Their ID is in</Label>
              <Input
                id="ans-id"
                placeholder="data.id"
                value={p.answer.idPath ?? ''}
                disabled={!can}
                onChange={(e) => set({ answer: { ...p.answer, idPath: e.target.value || undefined } })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ans-reason">Why not, in</Label>
              <Input
                id="ans-reason"
                placeholder="reason"
                value={p.answer.reasonPath ?? ''}
                disabled={!can}
                onChange={(e) => set({ answer: { ...p.answer, reasonPath: e.target.value || undefined } })}
              />
            </div>
          </div>

          <div className="flex items-start gap-2">
            <Switch
              id="leads-idem"
              checked={p.idempotent}
              disabled={!can}
              onCheckedChange={(v) => set({ idempotent: v })}
            />
            <Label htmlFor="leads-idem" className="leading-snug">
              The advertiser ignores a lead ID it has already had
              <span className="block text-xs font-normal text-muted-foreground">
                Then a lead whose answer was lost is sent again by itself. Otherwise it waits as unclear for
                you to check, so it is never sent twice.
              </span>
            </Label>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label>Calling hours</Label>
                <Select
                  value={p.schedule.mode}
                  disabled={!can}
                  onValueChange={(v) =>
                    set({
                      schedule: {
                        ...p.schedule,
                        mode: v,
                        windows:
                          v === 'custom' && !p.schedule.windows.length
                            ? [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }]
                            : p.schedule.windows,
                      },
                    })
                  }
                >
                  <SelectTrigger aria-label="Calling hours">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="always">At any time</SelectItem>
                    <SelectItem value="business">Business hours (Monday to Friday, 9:00 to 18:00)</SelectItem>
                    <SelectItem value="custom">These hours</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sched-tz">Time zone</Label>
                <Input
                  id="sched-tz"
                  value={p.schedule.timeZone}
                  disabled={!can || p.schedule.mode === 'always'}
                  onChange={(e) => set({ schedule: { ...p.schedule, timeZone: e.target.value } })}
                />
              </div>
            </div>
            {p.schedule.mode === 'custom' &&
              p.schedule.windows.map((w, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2" data-testid="schedule-window">
                  {DAYS.map((day, k) => (
                    <label key={day} className="flex items-center gap-1">
                      <Checkbox
                        checked={w.days.includes(k + 1)}
                        disabled={!can}
                        onCheckedChange={(v) =>
                          set({
                            schedule: {
                              ...p.schedule,
                              windows: p.schedule.windows.map((x, j) =>
                                j === i
                                  ? {
                                      ...x,
                                      days: v ? [...x.days, k + 1].sort() : x.days.filter((n) => n !== k + 1),
                                    }
                                  : x,
                              ),
                            },
                          })
                        }
                      />
                      {day}
                    </label>
                  ))}
                  <Input
                    aria-label={`Hours ${i + 1} from`}
                    className="w-24"
                    value={w.from}
                    disabled={!can}
                    onChange={(e) =>
                      set({
                        schedule: {
                          ...p.schedule,
                          windows: p.schedule.windows.map((x, j) =>
                            j === i ? { ...x, from: e.target.value } : x,
                          ),
                        },
                      })
                    }
                  />
                  <Input
                    aria-label={`Hours ${i + 1} to`}
                    className="w-24"
                    value={w.to}
                    disabled={!can}
                    onChange={(e) =>
                      set({
                        schedule: {
                          ...p.schedule,
                          windows: p.schedule.windows.map((x, j) =>
                            j === i ? { ...x, to: e.target.value } : x,
                          ),
                        },
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Remove hours"
                    disabled={!can}
                    onClick={() =>
                      set({
                        schedule: { ...p.schedule, windows: p.schedule.windows.filter((_, j) => j !== i) },
                      })
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            {p.schedule.mode === 'custom' && can && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  set({
                    schedule: {
                      ...p.schedule,
                      windows: [...p.schedule.windows, { days: [6], from: '10:00', to: '14:00' }],
                    },
                  })
                }
              >
                <Plus className="mr-1 size-4" /> Add hours
              </Button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="retry-n">Tries in all</Label>
              <Input
                id="retry-n"
                type="number"
                value={p.retries.attempts}
                disabled={!can}
                onChange={(e) => set({ retries: { ...p.retries, attempts: Number(e.target.value) } })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="retry-m">Minutes before each retry</Label>
              <Input
                id="retry-m"
                value={p.retries.minutes.join(', ')}
                disabled={!can}
                onChange={(e) =>
                  set({ retries: { ...p.retries, minutes: list(e.target.value).map(Number) } })
                }
              />
            </div>
          </div>
        </section>

        <section className="space-y-2 border-t pt-4">
          <h3 className="font-medium">Status updates from the advertiser</h3>
          <p className="text-muted-foreground">
            The advertiser posts <code>{'{ lead_id or external_id, status }'}</code> to{' '}
            <code className="break-all" data-testid="status-url">
              {p.statusUrl}
            </code>
            , signed with the status secret as the Events API is.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {p.hasStatusSecret ? (
              <Badge variant="secondary">Status secret set</Badge>
            ) : (
              <Badge variant="outline">No status secret</Badge>
            )}
            {can && p.exists && (
              <Button variant="outline" size="sm" onClick={newStatusSecret} data-testid="new-status-secret">
                {p.hasStatusSecret ? 'Make a new status secret' : 'Make a status secret'}
              </Button>
            )}
          </div>
          {shownSecret && (
            <div className="rounded border p-2" data-testid="status-secret">
              <p className="font-medium">Give this to the advertiser now: it is not shown again.</p>
              <code className="break-all">{shownSecret}</code>
            </div>
          )}
          {p.statusMap.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2" data-testid="status-map-row">
              <Input
                aria-label={`Their status ${i + 1}`}
                value={r.theirs}
                disabled={!can}
                onChange={(e) =>
                  set({
                    statusMap: p.statusMap.map((x, j) => (j === i ? { ...x, theirs: e.target.value } : x)),
                  })
                }
              />
              <Select
                value={r.ours}
                disabled={!can}
                onValueChange={(v) =>
                  set({ statusMap: p.statusMap.map((x, j) => (j === i ? { ...x, ours: v } : x)) })
                }
              >
                <SelectTrigger aria-label={`Our status ${i + 1}`}>
                  <SelectValue placeholder="Ours" />
                </SelectTrigger>
                <SelectContent>
                  {d.statuses.map((s) => (
                    <SelectItem key={s.key} value={s.key}>
                      {s.label.en}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Remove status"
                disabled={!can}
                onClick={() => set({ statusMap: p.statusMap.filter((_, j) => j !== i) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {can && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                set({ statusMap: [...p.statusMap, { theirs: '', ours: d.statuses[0]?.key ?? '' }] })
              }
            >
              <Plus className="mr-1 size-4" /> Add their status
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            A status of theirs not in this list is taken if it is one of your status keys.
          </p>
        </section>

        <div className="flex flex-wrap gap-2 border-t pt-4">
          {can && (
            <Button onClick={save} disabled={saving} data-testid="save-offer-leads">
              Save leads
            </Button>
          )}
          {p.exists && p.url && (
            <Button variant="outline" onClick={showPreview} data-testid="preview-lead-request">
              Show a sample request
            </Button>
          )}
        </div>
        {preview && (
          <pre
            className="max-h-80 overflow-auto rounded bg-muted p-2 text-xs"
            data-testid="lead-request-preview"
          >
            {preview}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}
