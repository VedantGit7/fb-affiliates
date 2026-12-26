'use client';

/**
 * The partner's campaigns (PRT-10): each campaign's results for a period, the commission plan it
 * earns under now and the plan changes already scheduled. Campaigns are what `c=` carries in a
 * link; a new one can be added here or by using a new key in the link builder.
 */
import { msg } from '@fb/i18n';
import { Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { AnalyticsButton } from '@/components/link-tools';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

interface PlanAt {
  from: string | null;
  name: string;
  headline: string;
  forExisting: boolean;
}
interface Plans {
  current: PlanAt | null;
  upcoming: PlanAt[];
}
interface Totals {
  clicks: number;
  signups: number;
  customers: number;
  commissionCents: number;
}
interface Campaign extends Totals {
  id: string;
  key: string;
  name: string;
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
  createdAt: string;
  ownPlan: boolean;
  plans: Plans;
}
interface Data {
  campaigns: Campaign[];
  // Null for a team member limited to some campaigns (PRT-13)
  withoutCampaign: (Totals & { plans: Plans }) | null;
  campaignLimited?: boolean;
}

const PERIODS: [string, string, number][] = [
  ['7', msg('Last 7 days'), 7],
  ['30', msg('Last 30 days'), 30],
  ['90', msg('Last 90 days'), 90],
  ['365', msg('Last 12 months'), 365],
];
const STATUS_LABEL = { ACTIVE: msg('Active'), PAUSED: msg('Paused'), ARCHIVED: msg('Archived') } as const;
const day = (tr: PageTranslate, iso: string) =>
  new Date(iso).toLocaleDateString(tr.dates, { dateStyle: 'medium' });

function PlanLines({ plans }: { plans: Plans }) {
  const tr = useT();
  return (
    <div className="space-y-1 text-sm">
      <p>
        <span className="text-muted-foreground">{tr('Plan now:')}</span>{' '}
        {plans.current ? (
          <>
            <span className="font-medium">{plans.current.name}</span> — {tr(plans.current.headline)}
          </>
        ) : (
          <span className="text-muted-foreground">{tr('none set; ask your manager')}</span>
        )}
      </p>
      {plans.upcoming.map((p) => (
        <p key={p.from}>
          <span className="text-muted-foreground">
            {tr('From {from}:', { from: p.from ? day(tr, p.from) : '—' })}
          </span>{' '}
          <span className="font-medium">{p.name}</span> — {tr(p.headline)}
          {!p.forExisting && (
            <span className="text-xs text-muted-foreground"> {tr('(traders who join from then on)')}</span>
          )}
        </p>
      ))}
    </div>
  );
}

function Numbers({ t }: { t: Totals }) {
  const tr = useT();
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      {(
        [
          [tr('Clicks'), t.clicks],
          [tr('Sign-ups'), t.signups],
          [tr('Customers'), t.customers],
          [tr('Commission'), money(t.commissionCents)],
        ] as const
      ).map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="font-semibold tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function PartnerCampaignsPage() {
  const tr = useT();
  const [data, setData] = useState<Data | null>(null);
  const [period, setPeriod] = useState('30');
  const [showArchived, setShowArchived] = useState(false);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const days = PERIODS.find((p) => p[0] === period)?.[2] ?? 30;
    const q = new URLSearchParams({ days: String(days) });
    const res = await fetch(`/api/affiliate/campaigns?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not load your campaigns'));
    setData(body);
  }, [period]);
  useEffect(() => {
    load();
  }, [load]);

  async function change(id: string, patch: { name?: string; status?: string }) {
    const res = await fetch(`/api/affiliate/campaigns/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not change the campaign'));
    toast.success(tr('Campaign changed'));
    await load();
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/affiliate/campaigns', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, name: name || undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? tr('Could not add the campaign'));
      toast.success(tr('Campaign added'));
      setKey('');
      setName('');
      await load();
    } catch (err) {
      toast.error(tr((err as Error).message));
    } finally {
      setBusy(false);
    }
  }

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const list = data.campaigns.filter((c) => showArchived || c.status !== 'ARCHIVED');
  const archived = data.campaigns.length - data.campaigns.filter((c) => c.status !== 'ARCHIVED').length;
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Campaigns')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr.rich(
            'Group your links by campaign to compare them. Each shows the plan it earns under now and any change already planned. Use a campaign in the <link>link builder</link> or on <link2>creatives</link2>.',
            {
              link: (c) => (
                <Link className="underline" href="/affiliate/links">
                  {c}
                </Link>
              ),
              link2: (c) => (
                <Link className="underline" href="/affiliate/creatives">
                  {c}
                </Link>
              ),
            },
          )}
        </p>
      </div>

      {!data.campaignLimited && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tr('Add a campaign')}</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={add} className="flex flex-wrap items-end gap-3">
              <div className="grid min-w-[12rem] flex-1 gap-1.5">
                <Label htmlFor="c-key">{tr('Key (in your links)')}</Label>
                <Input
                  id="c-key"
                  placeholder="youtube-may"
                  maxLength={64}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </div>
              <div className="grid min-w-[12rem] flex-1 gap-1.5">
                <Label htmlFor="c-name">{tr('Name (optional)')}</Label>
                <Input id="c-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <Button type="submit" disabled={busy || !key.trim()}>
                <Plus className="mr-1 h-4 w-4" /> {tr('Add')}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{tr('Your campaigns')}</h2>
        <div className="flex flex-wrap items-center gap-3">
          {archived > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              {tr('Show archived ({archived})', { archived })}
            </label>
          )}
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

      {data.withoutCampaign && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{tr('Links without a campaign')}</CardTitle>
            <CardDescription>{tr('Your default link and links with no c= value.')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Numbers t={data.withoutCampaign} />
            <PlanLines plans={data.withoutCampaign.plans} />
          </CardContent>
        </Card>
      )}

      {list.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tr('No campaigns yet.')}</p>
      ) : (
        list.map((c) => (
          <Card key={c.id}>
            <CardHeader className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {c.name}
                  <Badge variant="outline" className="font-mono">
                    c={c.key}
                  </Badge>
                  {c.ownPlan && <Badge>{tr('Own plan')}</Badge>}
                  {c.status !== 'ACTIVE' && <Badge variant="secondary">{tr(STATUS_LABEL[c.status])}</Badge>}
                </CardTitle>
                <div className="flex items-center gap-2">
                  <AnalyticsButton
                    scope={{ campaign: c.id }}
                    title={tr('Campaign {name}', { name: c.name })}
                    iconOnly
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={tr('Rename {name}', { name: c.name })}
                    onClick={() => {
                      const n = window.prompt(tr('New name'), c.name)?.trim();
                      if (n && n !== c.name) change(c.id, { name: n });
                    }}
                  >
                    <Pencil className="h-3 w-3" />
                  </Button>
                  <select
                    aria-label={tr('Status of {name}', { name: c.name })}
                    className="h-8 rounded-md border bg-background px-2 text-sm"
                    value={c.status}
                    onChange={(e) => change(c.id, { status: e.target.value })}
                  >
                    {Object.entries(STATUS_LABEL).map(([k, l]) => (
                      <option key={k} value={k}>
                        {tr(l)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <Numbers t={c} />
              <PlanLines plans={c.plans} />
            </CardContent>
          </Card>
        ))
      )}
      <p className="text-xs text-muted-foreground">
        {tr(
          'Paused and archived campaigns are hidden from the pickers; links that use them keep working and keep counting.',
        )}
      </p>
    </div>
  );
}
