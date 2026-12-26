'use client';

/**
 * The partner's creatives (MKT-1, MKT-2): banners, videos, mailers, social posts, logos and
 * documents with the partner's link built in. Pick a campaign and sub-ID once; every link, embed
 * code and text below uses them. Results per creative (banner views and click-through rate, clicks,
 * sign-ups, EPC) for a period. Favourites and "New" badges (MKT-5) help to find one again.
 */
import { msg } from '@fb/i18n';
import {
  bannerEmbedCode,
  CREATIVE_KINDS,
  type CreativeKindKey,
  fillLink,
  fillMailerHtml,
  isNewCreative,
  LANGUAGES,
  NEW_CREATIVE_DAYS,
  sizeLabel,
} from '@fb/shared/marketing';
import { Code, Copy, Download, ExternalLink, FileText, Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { money } from '@/components/kpi';
import { AnalyticsButton, QrButton } from '@/components/link-tools';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

interface Stat {
  clicks: number;
  signups: number;
  firstPurchases: number;
  commissionCents: number;
  epcCents: number | null;
  impressions: number;
  clickRate: number | null;
}
interface Creative {
  id: string;
  name: string;
  description: string | null;
  kind: CreativeKindKey;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  externalUrl: string | null;
  fileUrl: string | null;
  subject: string | null;
  body: string | null;
  language: string | null;
  countries: string[];
  landingPage: { name: string; url: string } | null;
  tags: string[];
  link: string;
  publishedAt: string | null;
  favourite: boolean;
  // Null for a team member limited to some campaigns: these results cover every campaign
  stats: Stat | null;
}
interface Data {
  range: { from: string; to: string };
  country: string | null;
  campaigns: { key: string; name: string }[];
  creatives: Creative[];
}

const PERIODS: [string, string, number][] = [
  ['7', msg('Last 7 days'), 7],
  ['30', msg('Last 30 days'), 30],
  ['90', msg('Last 90 days'), 90],
];

/** `done` is the whole message, so each language can word it its own way */
function copy(text: string, done: string) {
  navigator.clipboard.writeText(text);
  toast.success(done);
}

const bytes = (n: number | null) =>
  n == null
    ? ''
    : n >= 1_048_576
      ? `${(n / 1_048_576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(n / 1024))} KB`;

export default function PartnerCreativesPage() {
  const tr = useT();
  const [data, setData] = useState<Data | null>(null);
  const [period, setPeriod] = useState('30');
  const [kind, setKind] = useState('');
  const [language, setLanguage] = useState('');
  const [size, setSize] = useState('');
  const [mine, setMine] = useState(false);
  const [favourites, setFavourites] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [campaign, setCampaign] = useState('');
  const [s1, setS1] = useState('');

  const load = useCallback(async () => {
    const days = PERIODS.find((p) => p[0] === period)?.[2] ?? 30;
    const q = new URLSearchParams({ days: String(days) });
    const res = await fetch(`/api/affiliate/creatives?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not load the creatives'));
    setData(body);
  }, [period]);
  useEffect(() => {
    load();
  }, [load]);

  const linkFor = useCallback(
    (c: Creative) => {
      const u = new URL(c.link);
      if (campaign) u.searchParams.set('c', campaign);
      if (s1.trim()) u.searchParams.set('s1', s1.trim().slice(0, 255));
      return u.toString();
    },
    [campaign, s1],
  );

  const options = useMemo(() => {
    const list = data?.creatives ?? [];
    return {
      kinds: [...new Set(list.map((c) => c.kind))],
      languages: [...new Set(list.map((c) => c.language).filter((l): l is string => !!l))].sort(),
      sizes: [...new Set(list.map((c) => sizeLabel(c.width, c.height)).filter((s): s is string => !!s))].sort(
        (a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
      ),
    };
  }, [data]);

  const shown = useMemo(
    () =>
      (data?.creatives ?? []).filter(
        (c) =>
          (!kind || c.kind === kind) &&
          (!language || c.language === language || !c.language) &&
          (!size || sizeLabel(c.width, c.height) === size) &&
          (!favourites || c.favourite) &&
          (!fresh || isNewCreative(c.publishedAt)) &&
          (!mine || !c.countries.length || (data?.country && c.countries.includes(data.country))),
      ),
    [data, kind, language, size, mine, favourites, fresh],
  );

  /** Shown at once; put back if saving fails. */
  async function setFavourite(c: Creative, on: boolean) {
    const mark = (favourite: boolean) =>
      setData(
        (d) => d && { ...d, creatives: d.creatives.map((x) => (x.id === c.id ? { ...x, favourite } : x)) },
      );
    mark(on);
    const res = await fetch(`/api/affiliate/creatives/${c.id}/favourite`, { method: on ? 'PUT' : 'DELETE' });
    if (!res.ok) {
      mark(!on);
      toast.error(tr('Could not save the favourite'));
    }
  }

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const select = 'h-9 rounded-md border bg-background px-3 text-sm';
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{tr('Creatives')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr(
            'Banners, videos, emails and posts with your link built in. Clicks on them count for you, and you can see which ones work.',
          )}
        </p>
      </div>

      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-2 lg:grid-cols-4">
          <div className="grid gap-1.5">
            <Label htmlFor="cr-campaign">{tr('Campaign for these links')}</Label>
            <select
              id="cr-campaign"
              className={select}
              value={campaign}
              onChange={(e) => setCampaign(e.target.value)}
            >
              <option value="">{tr('No campaign')}</option>
              {data.campaigns.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cr-s1">{tr('Sub-ID s1 (optional)')}</Label>
            <Input id="cr-s1" maxLength={255} value={s1} onChange={(e) => setS1(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cr-period">{tr('Results for')}</Label>
            <select
              id="cr-period"
              className={select}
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
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={tr('Type')}
          className={select}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">{tr('All types')}</option>
          {options.kinds.map((k) => (
            <option key={k} value={k}>
              {tr(CREATIVE_KINDS[k].label)}
            </option>
          ))}
        </select>
        {options.languages.length > 0 && (
          <select
            aria-label={tr('Language')}
            className={select}
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          >
            <option value="">{tr('All languages')}</option>
            {options.languages.map((l) => (
              <option key={l} value={l}>
                {tr(LANGUAGES[l] ?? l)}
              </option>
            ))}
          </select>
        )}
        {options.sizes.length > 0 && (
          <select
            aria-label={tr('Size')}
            className={select}
            value={size}
            onChange={(e) => setSize(e.target.value)}
          >
            <option value="">{tr('All sizes')}</option>
            {options.sizes.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        {data.country && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            {tr('Only ones for {country}', { country: data.country })}
          </label>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={favourites} onChange={(e) => setFavourites(e.target.checked)} />
          {tr('Favourites ({filter})', { filter: data.creatives.filter((c) => c.favourite).length })}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />
          {tr('New ({filter})', {
            filter: data.creatives.filter((c) => isNewCreative(c.publishedAt)).length,
          })}
        </label>
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {data.creatives.length
            ? tr('No creatives match these filters.')
            : tr('No creatives yet. Check back soon.')}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((c) => (
            <CreativeCard key={c.id} c={c} link={linkFor(c)} onFavourite={(on) => setFavourite(c, on)} />
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {tr(
          'EPC is your commission per click on the creative in the period. Sign-ups and buyers count on the day they happen. Views and the click-through rate (CTR) are of banners placed with the embed code; codes copied before views were counted need to be copied again. “New” is for creatives added in the last {NEW_CREATIVE_DAYS} days.',
          { NEW_CREATIVE_DAYS },
        )}
      </p>
    </div>
  );
}

function Preview({ c, link }: { c: Creative; link: string }) {
  const tr = useT();
  const src = c.fileUrl ?? c.externalUrl;
  if (c.kind === 'MAILER' && c.body)
    return (
      <iframe
        title={tr('Preview of {name}', { name: c.name })}
        sandbox=""
        srcDoc={fillMailerHtml(c.body, link)}
        className="h-48 w-full rounded-md border bg-white"
      />
    );
  if (c.mimeType?.startsWith('image/') && c.fileUrl)
    return (
      <div className="flex h-48 items-center justify-center overflow-hidden rounded-md border bg-muted/40 p-2">
        <img src={c.fileUrl} alt={c.name} className="max-h-full max-w-full object-contain" loading="lazy" />
      </div>
    );
  if (c.mimeType?.startsWith('video/') && c.fileUrl)
    return (
      // biome-ignore lint/a11y/useMediaCaption: a marketing video the programme supplies, without a captions file
      <video src={c.fileUrl} controls preload="metadata" className="h-48 w-full rounded-md border bg-black" />
    );
  if (c.kind === 'SOCIAL' && c.body)
    return (
      <p className="h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]">
        {fillLink(c.body, link)}
      </p>
    );
  return (
    <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-md border bg-muted/40 text-sm text-muted-foreground">
      <FileText className="h-8 w-8" />
      <span className="max-w-full truncate px-2">{c.fileName ?? (src ? new URL(src).hostname : c.name)}</span>
    </div>
  );
}

function CreativeCard({
  c,
  link,
  onFavourite,
}: {
  c: Creative;
  link: string;
  onFavourite: (on: boolean) => void;
}) {
  const tr = useT();
  const size = sizeLabel(c.width, c.height);
  const image = c.mimeType?.startsWith('image/') && c.fileUrl;
  return (
    <Card className="flex flex-col">
      <CardContent className="flex flex-1 flex-col gap-3 pt-6">
        <Preview c={c} link={link} />
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-2">
            <h2 className="min-w-0 break-words font-semibold">{c.name}</h2>
            <Button
              size="sm"
              variant="ghost"
              className="-mt-1 shrink-0"
              aria-pressed={c.favourite}
              aria-label={tr('Favourite {name}', { name: c.name })}
              title={c.favourite ? tr('Remove from favourites') : tr('Add to favourites')}
              onClick={() => onFavourite(!c.favourite)}
            >
              <Star className={c.favourite ? 'h-4 w-4 fill-current' : 'h-4 w-4 text-muted-foreground'} />
            </Button>
          </div>
          <div className="flex flex-wrap gap-1">
            {isNewCreative(c.publishedAt) && <Badge>{tr('New')}</Badge>}
            <Badge variant="secondary">{tr(CREATIVE_KINDS[c.kind].label)}</Badge>
            {size && <Badge variant="outline">{size}</Badge>}
            {c.language && <Badge variant="outline">{tr(LANGUAGES[c.language] ?? c.language)}</Badge>}
            {c.countries.length > 0 && (
              <Badge variant="outline" title={c.countries.join(', ')}>
                {c.countries.length > 3
                  ? `${c.countries.slice(0, 3).join(', ')} +${c.countries.length - 3}`
                  : c.countries.join(', ')}
              </Badge>
            )}
          </div>
          {c.description && <p className="text-sm text-muted-foreground">{tr(c.description)}</p>}
          {c.landingPage && (
            <p className="text-xs text-muted-foreground">
              {tr('Goes to: {name}', { name: c.landingPage.name })}
            </p>
          )}
          {c.kind === 'MAILER' && c.subject && (
            <p className="text-sm">
              <span className="text-muted-foreground">{tr('Subject:')}</span> {c.subject}
            </p>
          )}
        </div>
        {c.stats && (
          <p className="text-xs text-muted-foreground tabular-nums">
            {c.stats.impressions > 0 &&
              `${tr('{impressions} views · CTR {clickRate}% ·', {
                impressions: c.stats.impressions,
                clickRate: ((c.stats.clickRate ?? 0) * 100).toFixed(1),
              })} `}
            {tr('{clicks} clicks · {signups} sign-ups · {firstPurchases} buyers · EPC {epcCents}', {
              clicks: c.stats.clicks,
              signups: c.stats.signups,
              firstPurchases: c.stats.firstPurchases,
              epcCents: c.stats.epcCents == null ? '—' : money(c.stats.epcCents),
            })}
          </p>
        )}
        <div className="mt-auto flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => copy(link, tr('Link copied'))}>
            <Copy className="mr-1 h-3 w-3" /> {tr('Link')}
          </Button>
          {image && (c.kind === 'BANNER' || c.kind === 'LOGO' || c.kind === 'SOCIAL') && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                copy(
                  bannerEmbedCode({
                    link,
                    imageUrl: c.fileUrl as string,
                    alt: c.name,
                    width: c.width,
                    height: c.height,
                  }),
                  tr('Embed code copied'),
                )
              }
            >
              <Code className="mr-1 h-3 w-3" /> {tr('Embed code')}
            </Button>
          )}
          {c.kind === 'SOCIAL' && c.body && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => copy(fillLink(c.body as string, link), tr('Post text copied'))}
            >
              <Copy className="mr-1 h-3 w-3" /> {tr('Text')}
            </Button>
          )}
          {c.kind === 'MAILER' && c.body && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => copy(fillMailerHtml(c.body as string, link), tr('Email HTML copied'))}
            >
              <Code className="mr-1 h-3 w-3" /> HTML
            </Button>
          )}
          {c.fileUrl && (
            <Button size="sm" variant="outline" asChild>
              <a href={`${c.fileUrl}?download=1`} download>
                <Download className="mr-1 h-3 w-3" /> {bytes(c.fileSize) || tr('Download')}
              </a>
            </Button>
          )}
          {c.externalUrl && (
            <Button size="sm" variant="outline" asChild>
              <a href={c.externalUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="mr-1 h-3 w-3" /> {tr('Open')}
              </a>
            </Button>
          )}
          <QrButton value={link} name={c.name} />
          <AnalyticsButton scope={{ creative: c.id }} title={c.name} iconOnly />
        </div>
      </CardContent>
    </Card>
  );
}
