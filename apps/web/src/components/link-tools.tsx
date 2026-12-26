'use client';

/**
 * Tools for a partner's links (P2 step 2.9): a QR code for any link (BEY-8), as SVG or PNG, and
 * the analytics for a link (clicks by country, device, browser, referrer, UTM and sub-ID, per
 * day, and the latest clicks, refreshed live).
 */
import { msg } from '@fb/i18n';
import { BarChart3, Download, QrCode, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import QRCode from 'react-qr-code';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A button that shows the link as a QR code, to download as SVG or PNG. */
export function QrButton({ value, name = 'link' }: { value: string; name?: string }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const file = name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase() || 'link';

  function svgText() {
    const svg = box.current?.querySelector('svg');
    if (!svg) return null;
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', '512');
    copy.setAttribute('height', '512');
    return new XMLSerializer().serializeToString(copy);
  }
  function downloadSvg() {
    const t = svgText();
    if (t) save(new Blob([t], { type: 'image/svg+xml' }), `qr-${file}.svg`);
  }
  function downloadPng() {
    const t = svgText();
    if (!t) return;
    const img = new Image();
    const url = URL.createObjectURL(new Blob([t], { type: 'image/svg+xml' }));
    img.onload = () => {
      const size = 1024;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, 64, 64, size - 128, size - 128);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => b && save(b, `qr-${file}.png`), 'image/png');
    };
    img.onerror = () => toast.error(tr('Could not make the PNG'));
    img.src = url;
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={tr('QR code for {name}', { name })}
      >
        <QrCode className="h-3 w-3" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{tr('QR code')}</DialogTitle>
            <DialogDescription className="break-all text-xs">{value}</DialogDescription>
          </DialogHeader>
          <div ref={box} className="mx-auto rounded-md bg-white p-4">
            <QRCode value={value} size={220} level="M" title={tr('QR code for {name}', { name })} />
          </div>
          <div className="flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={downloadSvg}>
              <Download className="mr-1 h-3 w-3" /> SVG
            </Button>
            <Button size="sm" variant="outline" onClick={downloadPng}>
              <Download className="mr-1 h-3 w-3" /> PNG
            </Button>
          </div>
          <p className="text-center text-xs text-muted-foreground">
            {tr('Test it with your phone before printing. Scans count as clicks.')}
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ─── Analytics ───────────────────────────────────────────────────

export interface AnalyticsScope {
  shortLink?: string;
  campaign?: string;
  creative?: string;
  smartLink?: string;
}

/** Where the analytics come from: the signed-in partner's, or one partner's for staff. */
export const partnerAnalytics = (affiliateId: string) =>
  `/api/admin/affiliates/${affiliateId}/links/analytics`;
const OWN_ANALYTICS = '/api/affiliate/links/analytics';

interface Analytics {
  range: { from: string; to: string };
  dimensions: { key: string; label: string }[];
  totals: { clicks: number; uniqueClicks: number; bots: number; signups: number; buyers: number };
  series: { day: string; clicks: number; uniqueClicks: number }[];
  breakdown: {
    dimension: string;
    label: string;
    rows: { value: string; clicks: number; uniqueClicks: number; signups: number; buyers: number }[];
  };
  latest: {
    id: string;
    createdAt: string;
    country: string | null;
    device: string | null;
    browser: string | null;
    os: string | null;
    referrer: string | null;
    isBot: boolean;
    isUnique: boolean;
    s1: string | null;
  }[];
}

const RANGES: [string, string, number][] = [
  ['7', msg('Last 7 days'), 7],
  ['30', msg('Last 30 days'), 30],
  ['90', msg('Last 90 days'), 90],
];
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Days from `from` to `to` with the series filled in (days without clicks are 0). */
function fillDays(range: { from: string; to: string }, series: Analytics['series']) {
  const by = new Map(series.map((s) => [s.day, s]));
  const out: Analytics['series'] = [];
  for (let t = Date.parse(range.from); t <= Date.parse(range.to); t += 86_400_000) {
    const day = isoDay(new Date(t));
    out.push(by.get(day) ?? { day, clicks: 0, uniqueClicks: 0 });
  }
  return out;
}

function DailyClicks({ days }: { days: Analytics['series'] }) {
  const tr = useT();
  const max = Math.max(1, ...days.map((d) => d.clicks));
  const [hover, setHover] = useState<number | null>(null);
  const h = hover === null ? null : days[hover];
  return (
    <figure className="space-y-1">
      <figcaption className="flex justify-between text-xs text-muted-foreground">
        <span>{tr('Clicks per day')}</span>
        <span aria-live="polite">
          {h
            ? tr('{day}: {clicks} clicks, {uniqueClicks} unique', {
                day: h.day,
                clicks: h.clicks,
                uniqueClicks: h.uniqueClicks,
              })
            : tr('Most in a day: {max}', { max })}
        </span>
      </figcaption>
      <ul
        className="flex h-24 items-end gap-[2px] border-b border-border"
        aria-label={tr('Clicks per day from {day} to {day2}', { day: days[0]?.day, day2: days.at(-1)?.day })}
      >
        {days.map((d, i) => (
          <li key={d.day} className="flex h-full min-w-0 flex-1">
            {/* Each day is focusable, so the numbers are there by keyboard too */}
            <button
              type="button"
              className="flex h-full w-full items-end focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              aria-label={tr('{day}: {clicks} clicks, {uniqueClicks} unique', {
                day: d.day,
                clicks: d.clicks,
                uniqueClicks: d.uniqueClicks,
              })}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              <span
                className={`block w-full rounded-t-[4px] ${hover === i ? 'bg-primary' : 'bg-primary/70'}`}
                style={{ height: d.clicks ? `${Math.max(3, (d.clicks / max) * 100)}%` : 0 }}
              />
            </button>
          </li>
        ))}
      </ul>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{days[0]?.day}</span>
        <span>{days.at(-1)?.day}</span>
      </div>
    </figure>
  );
}

/** A button that opens the analytics for a link. */
export function AnalyticsButton({
  scope,
  title,
  label: given,
  iconOnly = false,
  source = OWN_ANALYTICS,
}: {
  scope: AnalyticsScope;
  title: string;
  label?: string;
  iconOnly?: boolean;
  source?: string;
}) {
  const tr = useT();
  const label = given ?? tr('Analytics');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={iconOnly ? `${label}: ${title}` : undefined}
      >
        <BarChart3 className={iconOnly ? 'h-3 w-3' : 'mr-1 h-3 w-3'} />
        {!iconOnly && label}
      </Button>
      {open && <AnalyticsDialog scope={scope} title={title} source={source} onClose={() => setOpen(false)} />}
    </>
  );
}

function AnalyticsDialog({
  scope,
  title,
  source,
  onClose,
}: {
  scope: AnalyticsScope;
  title: string;
  source: string;
  onClose: () => void;
}) {
  const tr = useT();
  const [range, setRange] = useState('30');
  const [by, setBy] = useState('country');
  const [live, setLive] = useState(false);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  // The scope as text, so a parent re-rendering with an equal object does not reload
  const scopeKey = JSON.stringify(scope);

  const load = useCallback(async () => {
    const days = RANGES.find((r) => r[0] === range)?.[2] ?? 30;
    const q = new URLSearchParams({ by, days: String(days) });
    for (const [k, v] of Object.entries(JSON.parse(scopeKey) as AnalyticsScope)) if (v) q.set(k, v);
    const res = await fetch(`${source}?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(tr(body.error) || tr('Could not load the analytics'));
    setError(null);
    setData(body);
  }, [range, by, scopeKey, source]);
  useEffect(() => {
    load();
  }, [load]);
  // Live view: refresh every 15 seconds while open
  useEffect(() => {
    if (!live) return;
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [live, load]);

  const t = data?.totals;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* The dialog is a grid: without min-w-0 its widest table (longer words in Spanish) widens
          every part past a phone's edge instead of scrolling by itself */}
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>{tr('Analytics')}</DialogTitle>
          <DialogDescription className="break-all">{title}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={tr('Period')}
            className="h-8 rounded-md border bg-background px-2 text-sm"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            {RANGES.map(([k, l]) => (
              <option key={k} value={k}>
                {tr(l)}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-live`} className="flex items-center gap-1 text-sm">
            <Switch id={`${id}-live`} checked={live} onCheckedChange={setLive} />
            {tr('Live')}
          </label>
          <Button size="sm" variant="ghost" onClick={load} aria-label={tr('Refresh')}>
            <RefreshCw className="h-3 w-3" />
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {data && t && (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {(
                [
                  [tr('Clicks'), t.clicks],
                  [tr('Unique'), t.uniqueClicks],
                  [tr('Sign-ups'), t.signups],
                  [tr('Buyers'), t.buyers],
                  [tr('Bots (not counted)'), t.bots],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="rounded-md border p-2">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
            <DailyClicks days={fillDays(data.range, data.series)} />
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  {tr('By {label}', { label: tr(data.breakdown.label).toLowerCase() })}
                </h3>
                <select
                  aria-label={tr('Break down by')}
                  className="h-8 rounded-md border bg-background px-2 text-sm"
                  value={by}
                  onChange={(e) => setBy(e.target.value)}
                >
                  {data.dimensions.map((d) => (
                    <option key={d.key} value={d.key}>
                      {tr(d.label)}
                    </option>
                  ))}
                </select>
              </div>
              {data.breakdown.rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tr('No clicks in the period.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{tr(data.breakdown.label)}</TableHead>
                        <TableHead className="text-right">{tr('Clicks')}</TableHead>
                        <TableHead className="text-right">{tr('Unique')}</TableHead>
                        <TableHead className="text-right">{tr('Sign-ups')}</TableHead>
                        <TableHead className="text-right">{tr('Buyers')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.breakdown.rows.map((r) => (
                        <TableRow key={r.value}>
                          <TableCell className="max-w-[16rem] break-all">
                            {r.value || <span className="text-muted-foreground">{tr('(none)')}</span>}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{r.clicks}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.uniqueClicks}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.signups}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.buyers}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">{tr('Latest clicks')}</h3>
              {data.latest.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tr('No clicks yet.')}</p>
              ) : (
                <ul className="divide-y rounded-md border text-xs">
                  {data.latest.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5">
                      <span className="tabular-nums text-muted-foreground">
                        {new Date(c.createdAt).toLocaleString(tr.dates)}
                      </span>
                      <span>{c.country ?? '—'}</span>
                      <span>{[c.device, c.browser, c.os].filter(Boolean).join(' · ') || '—'}</span>
                      {c.referrer && (
                        <span className="break-all text-muted-foreground">
                          {tr('from {referrer}', { referrer: c.referrer })}
                        </span>
                      )}
                      {c.s1 && <span className="font-mono">s1={c.s1}</span>}
                      {c.isBot && <Badge variant="outline">{tr('bot')}</Badge>}
                      {!c.isBot && !c.isUnique && <Badge variant="secondary">{tr('repeat')}</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
