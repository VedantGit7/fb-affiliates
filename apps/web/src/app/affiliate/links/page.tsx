'use client';

/**
 * The partner's links (SPEC PRT-4): the default and direct link, a link builder (campaign, sub-IDs,
 * landing page from the catalogue, UTM values and templates), short links, QR codes and analytics
 * for any link, results per campaign, short link and sub-ID for a period, and the partner's own
 * tracking domain (P2 step 2.9: MKT-4, TRK-10, BEY-8, BEY-9).
 */
import { msg } from '@fb/i18n';
import { fillUtm, LANGUAGES, UTM_FIELDS, type UtmField } from '@fb/shared/marketing';
import { Copy, Link2, Trash2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { AnalyticsButton, QrButton } from '@/components/link-tools';
import { SmartLinksCard } from '@/components/smart-links';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { SmartLinkView } from '@/lib/smart-links';
import { OwnDomainCard } from './own-domain';

interface Totals {
  clicks: number;
  signups: number;
  customers: number;
  commissionCents: number;
}
interface LinksData {
  referralCode: string;
  /** The parameter that carries the code in direct links */
  refParam: string;
  defaultLink: string;
  directLink: string;
  trackerUrl: string;
  landingUrl: string;
  allowedHosts: string[];
  campaigns: (Totals & { id: string | null; key: string | null; name: string })[];
  shortLinks: (Totals & {
    id: string;
    code: string;
    url: string;
    name: string | null;
    isActive: boolean;
    params: Record<string, string>;
    campaign: { key: string } | null;
  })[];
  subIds: { key: string; rows: (Totals & { value: string })[] };
  /** A team member limited to some campaigns: no results across every campaign (sub-IDs) */
  campaignLimited?: boolean;
  landingPages: {
    id: string;
    name: string;
    url: string;
    description: string | null;
    language: string | null;
    countries: string[];
    product: { name: string } | null;
  }[];
  utmTemplates: ({ id: string; name: string; mine: boolean } & Record<UtmField, string | null>)[];
}

const SUBS = ['s1', 's2', 's3', 's4', 's5'] as const;
const UTMS = UTM_FIELDS.map((f) => `utm_${f}` as const);
type Builder = { campaign: string; url: string; sl: string; name: string } & Record<
  (typeof SUBS)[number],
  string
> &
  Record<(typeof UTMS)[number], string>;
const BLANK: Builder = {
  campaign: '',
  url: '',
  sl: '',
  name: '',
  s1: '',
  s2: '',
  s3: '',
  s4: '',
  s5: '',
  utm_source: '',
  utm_medium: '',
  utm_campaign: '',
  utm_term: '',
  utm_content: '',
};
const PERIODS: [string, string, number | null][] = [
  ['7', msg('Last 7 days'), 7],
  ['30', msg('Last 30 days'), 30],
  ['90', msg('Last 90 days'), 90],
  ['all', msg('All time'), null],
];

/** `done` is the whole message, so each language can word it its own way */
function copy(text: string, done: string) {
  navigator.clipboard.writeText(text);
  toast.success(done);
}

function landingProblem(tr: PageTranslate, url: string, hosts: string[]): string | null {
  if (!url.trim()) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return tr('Enter the full address, starting with https://');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return tr('Use an https:// address');
  const host = u.hostname.toLowerCase();
  const ok = hosts.some((h) => {
    const a = h.toLowerCase().replace(/^\*\./, '');
    return host === a || host.endsWith(`.${a}`);
  });
  return ok ? null : tr('Links can land on {sites} only', { sites: hosts.join(', ') || tr('our website') });
}

function build(base: string, b: Builder, opts: { deepLink: boolean; ref?: { param: string; code: string } }) {
  const u = new URL(opts.deepLink || !b.url.trim() ? base : b.url.trim());
  if (opts.ref) u.searchParams.set(opts.ref.param, opts.ref.code);
  if (b.campaign.trim()) u.searchParams.set('c', b.campaign.trim().toLowerCase());
  for (const k of SUBS) if (b[k].trim()) u.searchParams.set(k, b[k].trim());
  for (const k of UTMS) if (b[k].trim()) u.searchParams.set(k, b[k].trim());
  if (opts.deepLink && b.url.trim()) u.searchParams.set('url', b.url.trim());
  if (opts.deepLink && b.sl) u.searchParams.set('sl', b.sl);
  return u.toString();
}

export default function PartnerLinksPage() {
  const tr = useT();
  const [period, setPeriod] = useState('30');
  const [sub, setSub] = useState('s1');
  const [data, setData] = useState<LinksData | null>(null);
  const [b, setB] = useState<Builder>(BLANK);
  const [saving, setSaving] = useState(false);
  const [template, setTemplate] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [smartLinks, setSmartLinks] = useState<SmartLinkView[]>([]);

  const load = useCallback(async () => {
    const days = PERIODS.find((p) => p[0] === period)?.[2];
    const q = new URLSearchParams({ sub });
    if (days) q.set('days', String(days));
    const res = await fetch(`/api/affiliate/links?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not load your links'));
    setData(body);
  }, [period, sub]);
  useEffect(() => {
    load();
  }, [load]);

  const problem = data ? landingProblem(tr, b.url, data.allowedHosts) : null;
  const campaignProblem =
    b.campaign.trim() && !/^[a-z0-9_-]{1,64}$/i.test(b.campaign.trim())
      ? tr('Campaign: letters, digits, - and _ only')
      : null;
  const built = useMemo(() => {
    if (!data || problem || campaignProblem) return null;
    return {
      tracking: build(`${data.trackerUrl}/r/${encodeURIComponent(data.referralCode)}`, b, { deepLink: true }),
      direct: build(data.landingUrl, b, {
        deepLink: false,
        ref: { param: data.refParam, code: data.referralCode },
      }),
    };
  }, [data, b, problem, campaignProblem]);
  const set = (k: keyof Builder) => (e: { target: { value: string } }) =>
    setB((x) => ({ ...x, [k]: e.target.value }));

  async function makeShort() {
    setSaving(true);
    try {
      const res = await fetch('/api/affiliate/links', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(Object.entries(b).filter(([, v]) => v.trim()))),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Could not make the short link'));
      copy(body.url, tr('Short link copied'));
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  /** Fills the UTM fields from a template, with its {campaign}, {s1}… and {partner} filled in. */
  function applyTemplate(id: string) {
    setTemplate(id);
    const t = data?.utmTemplates.find((x) => x.id === id);
    if (!t || !data) return;
    const filled = fillUtm(t, {
      campaign: b.campaign.trim().toLowerCase() || null,
      partner: data.referralCode,
      ...Object.fromEntries(SUBS.map((k) => [k, b[k].trim() || null])),
    });
    setB((x) => ({ ...x, ...Object.fromEntries(UTMS.map((k) => [k, filled[k] ?? ''])) }));
  }

  async function saveTemplate() {
    const res = await fetch('/api/affiliate/utm-templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: templateName,
        ...Object.fromEntries(UTM_FIELDS.map((f) => [f, b[`utm_${f}`]])),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not save the template'));
    toast.success(tr('Template saved'));
    setTemplateName('');
    setTemplate(body.id);
    await load();
  }

  async function removeTemplate(id: string) {
    const res = await fetch(`/api/affiliate/utm-templates/${id}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(tr('Could not remove the template'));
    setTemplate('');
    toast.success(tr('Template removed'));
    await load();
  }

  async function toggle(id: string, isActive: boolean) {
    const res = await fetch(`/api/affiliate/links/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isActive }),
    });
    if (!res.ok) return toast.error(tr('Could not change the link'));
    toast.success(isActive ? tr('Link on') : tr('Link off: clicks go to the website without credit to you'));
    await load();
  }

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const usable = smartLinks.filter((l) => l.isActive);
  const smartUrl = (code: string) =>
    build(
      `${data.trackerUrl}/r/${encodeURIComponent(data.referralCode)}`,
      { ...BLANK, sl: code },
      { deepLink: true },
    );

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Links')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr.rich(
            'Your referral code is <span>{referralCode}</span>. Traders who sign up through your links are yours.',
            { span: (c) => <span className="font-mono">{c}</span>, referralCode: data.referralCode },
          )}
        </p>
      </div>

      <Card>
        <CardContent className="space-y-3 pt-6 text-sm">
          {(
            [
              [tr('Default link'), data.defaultLink, tr('Goes through our tracker, then to the website.')],
              [
                tr('Direct link'),
                data.directLink,
                tr('Straight to the website, no redirect; counts on pages with our script.'),
              ],
            ] as const
          ).map(([name, url, help]) => (
            <div key={name} className="grid min-w-0 grid-cols-1 gap-1">
              <span className="font-medium">{name}</span>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{url}</code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copy(url, tr('{name} copied', { name }))}
                  aria-label={tr('Copy {name}', { name: name.toLowerCase() })}
                >
                  <Copy className="h-3 w-3" />
                </Button>
                <QrButton value={url} name={name} />
              </div>
              <span className="text-xs text-muted-foreground">{help}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{tr('Link builder')}</CardTitle>
          <CardDescription>
            {tr('Name a campaign and add sub-IDs to see which traffic works. Results appear below.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1.5">
              <Label htmlFor="b-campaign">{tr('Campaign')}</Label>
              <Input
                id="b-campaign"
                placeholder="youtube-may"
                value={b.campaign}
                onChange={set('campaign')}
              />
            </div>
            <div className="grid min-w-0 gap-1.5 sm:col-span-1 lg:col-span-3">
              <Label htmlFor="b-url">{tr('Landing page (optional)')}</Label>
              {(data.landingPages.length > 0 || usable.length > 0) && (
                <select
                  aria-label={tr('Choose a landing page')}
                  className="h-9 w-full min-w-0 truncate rounded-md border bg-background px-3 text-sm"
                  value={b.sl ? `sl:${b.sl}` : (data.landingPages.find((p) => p.url === b.url)?.id ?? '')}
                  onChange={(e) => {
                    const v = e.target.value;
                    setB((x) => ({
                      ...x,
                      sl: v.startsWith('sl:') ? v.slice(3) : '',
                      // A smart link keeps a typed address: it is used when no rule fits
                      url: v.startsWith('sl:')
                        ? x.url
                        : (data.landingPages.find((p) => p.id === v)?.url ?? ''),
                    }));
                  }}
                >
                  <option value="">
                    {tr('The website ({landingUrl})', { landingUrl: data.landingUrl })}
                  </option>
                  {data.landingPages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.language ? ` · ${tr(LANGUAGES[p.language] ?? p.language)}` : ''}
                      {p.countries.length
                        ? ` · ${p.countries.slice(0, 4).join(', ')}${p.countries.length > 4 ? '…' : ''}`
                        : ''}
                      {p.product ? ` · ${p.product.name}` : ''}
                    </option>
                  ))}
                  {usable.length > 0 && (
                    <optgroup label={tr('Smart links')}>
                      {usable.map((l) => (
                        <option key={l.id} value={`sl:${l.code}`}>
                          {l.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              )}
              <Input
                id="b-url"
                placeholder={
                  b.sl
                    ? tr('Page when no rule of the smart link fits (optional)')
                    : data.landingPages.length
                      ? tr('Or paste the address of a page')
                      : data.landingUrl
                }
                value={b.url}
                onChange={set('url')}
              />
            </div>
            {SUBS.map((k) => (
              <div key={k} className="grid gap-1.5">
                <Label htmlFor={`b-${k}`}>{tr('Sub-ID {k}', { k })}</Label>
                <Input id={`b-${k}`} value={b[k]} maxLength={255} onChange={set(k)} />
              </div>
            ))}
            <div className="grid gap-1.5">
              <Label htmlFor="b-name">{tr('Short link name (optional)')}</Label>
              <Input id="b-name" maxLength={80} value={b.name} onChange={set('name')} />
            </div>
          </div>
          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{tr('UTM values (optional)')}</legend>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={tr('UTM template')}
                className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm sm:flex-none"
                value={template}
                onChange={(e) => applyTemplate(e.target.value)}
              >
                <option value="">{tr('Use a template…')}</option>
                {data.utmTemplates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.mine ? tr(' (yours)') : ''}
                  </option>
                ))}
              </select>
              {data.utmTemplates.find((t) => t.id === template)?.mine && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => removeTemplate(template)}
                  aria-label={tr('Remove this template')}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {UTM_FIELDS.map((f) => (
                <div key={f} className="grid gap-1.5">
                  <Label htmlFor={`b-utm-${f}`}>{`utm_${f}`}</Label>
                  <Input id={`b-utm-${f}`} maxLength={255} value={b[`utm_${f}`]} onChange={set(`utm_${f}`)} />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={tr('Template name')}
                placeholder={tr('Save these as a template named…')}
                className="h-8 max-w-xs"
                maxLength={80}
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={saveTemplate}
                disabled={!templateName.trim() || UTMS.every((k) => !b[k].trim())}
              >
                {tr('Save template')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {tr(
                'Templates can use {campaign}, {s1}–{s5} and {partner}; they are filled from the fields above when you pick the template.',
              )}
            </p>
          </fieldset>
          {(problem || campaignProblem) && (
            <p className="text-sm text-destructive" role="alert">
              {campaignProblem ?? problem}
            </p>
          )}
          {built && (
            <div className="space-y-2 text-sm">
              {(
                [
                  [tr('Tracking link'), built.tracking],
                  // A direct link has no redirect, so a smart link cannot choose its page
                  ...(b.sl ? [] : [[tr('Direct link'), built.direct] as const]),
                ] as const
              ).map(([name, url]) => (
                <div key={name} className="flex flex-wrap items-center gap-2">
                  <span className="w-full shrink-0 text-muted-foreground sm:w-28">{name}</span>
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{url}</code>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copy(url, tr('{name} copied', { name }))}
                    aria-label={tr('Copy built {name}', { name: name.toLowerCase() })}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                  <QrButton value={url} name={tr('built {name}', { name: name.toLowerCase() })} />
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={makeShort} disabled={saving || !!problem || !!campaignProblem}>
              <Link2 className="mr-1 h-4 w-4" /> {saving ? tr('Making…') : tr('Make a short link')}
            </Button>
            <Button variant="outline" onClick={() => setB(BLANK)}>
              {tr('Clear')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <SmartLinksCard
        base="/api/affiliate/smart-links"
        pages={data.landingPages}
        website={data.landingUrl}
        linkFor={smartUrl}
        onChange={setSmartLinks}
      />

      <OwnDomainCard onChange={load} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{tr('Results')}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <AnalyticsButton scope={{}} title={tr('All your links')} label={tr('Analytics, all links')} />
          <select
            aria-label={tr('Period')}
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          >
            {PERIODS.map(([k, l]) => (
              <option key={k} value={k}>
                {tr(l)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ResultTable
        title={tr('Short links')}
        empty={tr('No short links yet. Make one with the builder.')}
        first={tr('Link')}
        rows={data.shortLinks.map((s) => ({
          ...s,
          key: s.id,
          cell: (
            <div className="space-y-1">
              <code className="block break-all text-xs">{s.url}</code>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1"
                  onClick={() => copy(s.url, tr('Short link copied'))}
                  aria-label={tr('Copy {code}', { code: s.code })}
                >
                  <Copy className="h-3 w-3" />
                </Button>
                <QrButton value={s.url} name={`short link ${s.code}`} />
                <AnalyticsButton scope={{ shortLink: s.id }} title={s.url} iconOnly />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {s.name && <span>{s.name}</span>}
                {s.campaign && <Badge variant="outline">{s.campaign.key}</Badge>}
                {Object.entries(s.params)
                  .filter(([k]) => k !== 'url' && k !== 'sl')
                  .map(([k, v]) => (
                    <span key={k} className="font-mono">
                      {k}={v}
                    </span>
                  ))}
                {s.params.sl && (
                  <Badge variant="outline">
                    {tr('Smart link: {name}', {
                      name: smartLinks.find((l) => l.code === s.params.sl)?.name ?? s.params.sl,
                    })}
                  </Badge>
                )}
                <label className="flex items-center gap-1">
                  <Switch
                    checked={s.isActive}
                    onCheckedChange={(on) => toggle(s.id, on)}
                    aria-label={tr('Short link {code} on', { code: s.code })}
                  />
                  {s.isActive ? tr('On') : tr('Off')}
                </label>
              </div>
            </div>
          ),
        }))}
      />
      <ResultTable
        title={tr('Campaigns')}
        empty={tr('No campaigns yet.')}
        first={tr('Campaign')}
        rows={data.campaigns.map((c) => ({
          ...c,
          key: c.id ?? 'none',
          cell: (
            <div className="flex items-center gap-2">
              <span className="min-w-0 break-words">{c.id ? c.name : tr(c.name)}</span>
              {c.id && (
                <AnalyticsButton
                  scope={{ campaign: c.id }}
                  title={tr('Campaign {name}', { name: c.name })}
                  iconOnly
                />
              )}
            </div>
          ),
        }))}
      />
      {!data.campaignLimited && (
        <ResultTable
          title={tr('Sub-IDs')}
          empty={tr('No clicks with {key} in the period.', { key: data.subIds.key })}
          first={data.subIds.key}
          action={
            <select
              aria-label={tr('Sub-ID')}
              className="h-8 rounded-md border bg-background px-2 text-sm"
              value={sub}
              onChange={(e) => setSub(e.target.value)}
            >
              {SUBS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          }
          rows={data.subIds.rows.map((r) => ({
            ...r,
            key: r.value,
            cell: <span className="font-mono text-xs">{r.value}</span>,
          }))}
        />
      )}
      <p className="text-xs text-muted-foreground">
        {tr(
          'Sign-ups and commission count against the link the trader clicked. Commission is net of reversals.',
        )}
      </p>
    </div>
  );
}

function ResultTable({
  title,
  empty,
  first,
  rows,
  action,
}: {
  title: string;
  empty: string;
  first: string;
  rows: (Totals & { key: string; cell: ReactNode })[];
  action?: ReactNode;
}) {
  const tr = useT();
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">{title}</CardTitle>
        {action}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{first}</TableHead>
                <TableHead className="text-right">{tr('Clicks')}</TableHead>
                <TableHead className="text-right">{tr('Sign-ups')}</TableHead>
                <TableHead className="text-right">{tr('Customers')}</TableHead>
                <TableHead className="text-right">{tr('Commission')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.key}>
                  <TableCell className="min-w-[10rem] max-w-[18rem] whitespace-normal break-words">
                    {r.cell}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.clicks}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.signups}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.customers}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(r.commissionCents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
