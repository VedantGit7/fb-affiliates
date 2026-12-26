'use client';

import { msg } from '@fb/i18n';
import { nameIn } from '@fb/shared/content-kit';
/**
 * Portal → Content kit (SPEC BEY-18): ads, posts and banners written by the AI from the current
 * offer, which the partner edits and then copies, downloads or embeds. Their tracking link and
 * the risk wording are always added after their words, by the server; they are shown but cannot
 * be edited.
 */
import { Check, Copy, Download, Loader2, RefreshCw, Send, Sparkles, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

type Tr = ReturnType<typeof useT>;

interface Item {
  id: string;
  kind: string;
  kindLabel: string;
  type: 'text' | 'banner';
  language: string;
  country: string | null;
  offerKey: string | null;
  templateKey: string | null;
  size: string | null;
  body: string;
  headline: string | null;
  cta: string | null;
  status: string;
  reviewNote: string | null;
  aiWritten: boolean;
  uses: number;
  updatedAt: string;
  link: string;
  wording: string | null;
  room: number | null;
  problems: string[];
  mayLeave: boolean;
  output: string | null;
  embed: string | null;
}

interface Kit {
  open: boolean;
  approval: boolean;
  link: string;
  country: string | null;
  kinds: {
    key: string;
    label: string;
    names?: Record<string, string>;
    type: 'text' | 'banner';
    maxChars: number | null;
  }[];
  sizes: string[];
  templates: { key: string; name: string; names?: Record<string, string> }[];
  tones: { key: string; label: string; names?: Record<string, string> }[];
  offers: {
    key: string;
    code: string | null;
    until: string | null;
    texts: Record<string, { title: string; details: string }>;
  }[];
  languages: string[];
  limits: { daily: number; ai: number };
  used: { made: number; ai: number };
  items: Item[];
}

const LANGUAGE: Record<string, string> = { en: 'English', es: 'Español' };

async function call<T>(url: string, method = 'GET', json?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(json !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(json),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

function Pick({
  label,
  value,
  options,
  onChange,
  id,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  id: string;
  disabled?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const NO_OFFER = '-';

export default function ContentKitPage() {
  const tr = useT();
  const [kit, setKit] = useState<Kit | null>(null);
  const load = useCallback(
    () =>
      call<Kit>('/api/affiliate/content-kit')
        .then(setKit)
        .catch((e) => toast.error(tr((e as Error).message))),
    [tr],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!kit)
    return (
      <div className="p-6">
        <Skeleton className="h-72 w-full" />
      </div>
    );
  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{tr('Content kit')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr(
            'Ads, posts and banners written for you from our current offer. Edit them, then copy, download or embed them. Your tracking link and the risk wording are always added.',
          )}
        </p>
      </div>
      {!kit.open ? (
        <Alert>
          <AlertDescription>{tr('The content kit is not open yet.')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <MakeCard kit={kit} tr={tr} onMade={load} />
          <div className="space-y-4">
            {kit.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{tr('Nothing made yet.')}</p>
            ) : (
              kit.items.map((it) => (
                <ItemCard key={`${it.id}-${it.updatedAt}`} item={it} kit={kit} tr={tr} onChanged={load} />
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}

function MakeCard({ kit, tr, onMade }: { kit: Kit; tr: Tr; onMade: () => void }) {
  const [kind, setKind] = useState(kit.kinds[0]?.key ?? '');
  const [language, setLanguage] = useState(
    kit.languages.includes(tr.locale) ? tr.locale : (kit.languages[0] ?? 'en'),
  );
  const [offer, setOffer] = useState(kit.offers[0]?.key ?? NO_OFFER);
  const [tone, setTone] = useState(kit.tones[0]?.key ?? '');
  const [template, setTemplate] = useState(kit.templates[0]?.key ?? '');
  const [size, setSize] = useState(kit.sizes[0] ?? '');
  const [busy, setBusy] = useState<'ai' | 'blank' | null>(null);
  const k = kit.kinds.find((x) => x.key === kind);
  const make = async (ai: boolean) => {
    setBusy(ai ? 'ai' : 'blank');
    try {
      await call('/api/affiliate/content-kit', 'POST', {
        kind,
        language,
        country: kit.country,
        offerKey: offer === NO_OFFER ? null : offer,
        tone,
        templateKey: template,
        size,
        ai,
      });
      onMade();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  };
  const full = kit.used.made >= kit.limits.daily;
  return (
    <Card data-testid="kit-make">
      <CardHeader>
        <CardTitle>{tr('Make something')}</CardTitle>
        <CardDescription>
          {tr('Made today: {made} of {daily} · AI today: {ai} of {aiDaily}', {
            made: kit.used.made,
            daily: kit.limits.daily,
            ai: kit.used.ai,
            aiDaily: kit.limits.ai,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Pick
            id="kit-kind"
            label={tr('What')}
            value={kind}
            options={kit.kinds.map((x) => ({ value: x.key, label: nameIn(x, tr.locale) }))}
            onChange={setKind}
          />
          {kit.languages.length > 1 && (
            <Pick
              id="kit-language"
              label={tr('Language')}
              value={language}
              options={kit.languages.map((l) => ({ value: l, label: LANGUAGE[l] ?? l }))}
              onChange={setLanguage}
            />
          )}
          <Pick
            id="kit-offer"
            label={tr('Offer')}
            value={offer}
            options={[
              ...kit.offers.map((o) => ({
                value: o.key,
                label: (o.texts[language] ?? o.texts.en)?.title ?? o.key,
              })),
              { value: NO_OFFER, label: tr('No offer') },
            ]}
            onChange={setOffer}
          />
          <Pick
            id="kit-tone"
            label={tr('Tone')}
            value={tone}
            options={kit.tones.map((t) => ({ value: t.key, label: nameIn(t, tr.locale) }))}
            onChange={setTone}
          />
          {k?.type === 'banner' && (
            <>
              <Pick
                id="kit-template"
                label={tr('Design')}
                value={template}
                options={kit.templates.map((t) => ({ value: t.key, label: nameIn(t, tr.locale) }))}
                onChange={setTemplate}
              />
              <Pick
                id="kit-size"
                label={tr('Size')}
                value={size}
                options={kit.sizes.map((s) => ({ value: s, label: s.replace('x', '×') }))}
                onChange={setSize}
              />
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!!busy || full || kit.used.ai >= kit.limits.ai} onClick={() => make(true)}>
            {busy === 'ai' ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="mr-2 h-4 w-4" />
            )}
            {tr('Write it with AI')}
          </Button>
          <Button variant="outline" disabled={!!busy || full} onClick={() => make(false)}>
            {tr('Write it myself')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const STATUS: Record<string, string> = {
  DRAFT: msg('Draft'),
  PENDING: msg('Waiting for approval'),
  APPROVED: msg('Approved'),
  REJECTED: msg('Not approved'),
  WITHDRAWN: msg('Withdrawn'),
};

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The banner as a PNG, drawn in the browser from our SVG (which counts as one download). */
async function bannerPng(id: string, size: string): Promise<Blob> {
  const res = await fetch(`/api/affiliate/content-kit/${id}/banner?size=${size}&download=1`);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'This cannot be used yet');
  const svg = await res.text();
  const [w, h] = size.split('x').map(Number) as [number, number];
  const img = new Image();
  img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(msg('This browser cannot make the picture'));
  ctx.drawImage(img, 0, 0, w * 2, h * 2);
  URL.revokeObjectURL(img.src);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(msg('This browser cannot make the picture')))),
      'image/png',
    ),
  );
}

function ItemCard({ item, kit, tr, onChanged }: { item: Item; kit: Kit; tr: Tr; onChanged: () => void }) {
  const [body, setBody] = useState(item.body);
  const [headline, setHeadline] = useState(item.headline ?? '');
  const [cta, setCta] = useState(item.cta ?? '');
  const [template, setTemplate] = useState(item.templateKey ?? '');
  const [size, setSize] = useState(item.size ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const withdrawn = item.status === 'WITHDRAWN';
  const dirty =
    body !== item.body ||
    headline !== (item.headline ?? '') ||
    cta !== (item.cta ?? '') ||
    template !== (item.templateKey ?? '') ||
    size !== (item.size ?? '');
  const run = async (what: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(what);
    try {
      await fn();
      if (done) toast.success(tr(done));
      onChanged();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    run(
      'save',
      () =>
        call(
          `/api/affiliate/content-kit/${item.id}`,
          'PATCH',
          item.type === 'banner' ? { headline, cta, templateKey: template, size } : { body },
        ),
      msg('Saved'),
    );
  const use = () => call(`/api/affiliate/content-kit/${item.id}`, 'POST', { action: 'use' });
  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    await use();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const over = item.room !== null && body.length > item.room;
  return (
    <Card data-testid="kit-item">
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">
            {(() => {
              const k = kit.kinds.find((x) => x.key === item.kind);
              return k ? nameIn(k, tr.locale) : item.kindLabel;
            })()}
          </CardTitle>
          <Badge
            variant={
              withdrawn || item.status === 'REJECTED'
                ? 'destructive'
                : item.status === 'APPROVED'
                  ? 'default'
                  : 'outline'
            }
            data-testid="kit-item-status"
          >
            {tr(STATUS[item.status] ?? item.status)}
          </Badge>
          {item.aiWritten && <Badge variant="secondary">{tr('Written by AI')}</Badge>}
          <span className="text-xs text-muted-foreground">{LANGUAGE[item.language] ?? item.language}</span>
        </div>
        {item.reviewNote && (withdrawn || item.status === 'REJECTED') && (
          <Alert variant="destructive">
            <AlertDescription>
              {withdrawn
                ? tr('Staff withdrew this: {note}', { note: item.reviewNote })
                : tr('Not approved: {note}', { note: item.reviewNote })}
            </AlertDescription>
          </Alert>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {item.type === 'text' ? (
          <div className="space-y-1">
            <Label htmlFor={`kit-body-${item.id}`}>{tr('Your text')}</Label>
            <Textarea
              id={`kit-body-${item.id}`}
              rows={5}
              disabled={withdrawn}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            {item.room !== null && (
              <p
                className={`text-xs ${over ? 'text-destructive' : 'text-muted-foreground'}`}
                data-testid="kit-room"
              >
                {tr('{used} of {room} characters', { used: body.length, room: item.room })}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`kit-headline-${item.id}`}>{tr('Headline')}</Label>
                <Input
                  id={`kit-headline-${item.id}`}
                  maxLength={90}
                  disabled={withdrawn}
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`kit-cta-${item.id}`}>{tr('Button')}</Label>
                <Input
                  id={`kit-cta-${item.id}`}
                  maxLength={24}
                  disabled={withdrawn}
                  value={cta}
                  onChange={(e) => setCta(e.target.value)}
                />
              </div>
              <Pick
                id={`kit-tpl-${item.id}`}
                disabled={withdrawn}
                label={tr('Design')}
                value={template}
                options={kit.templates.map((t) => ({ value: t.key, label: nameIn(t, tr.locale) }))}
                onChange={setTemplate}
              />
              <Pick
                id={`kit-sz-${item.id}`}
                disabled={withdrawn}
                label={tr('Size')}
                value={size}
                options={kit.sizes.map((s) => ({ value: s, label: s.replace('x', '×') }))}
                onChange={setSize}
              />
            </div>
            {item.size && !withdrawn && (
              // biome-ignore lint/performance/noImgElement: an SVG drawn by the server
              <img
                src={`/api/affiliate/content-kit/${item.id}/banner?size=${item.size}&v=${encodeURIComponent(item.updatedAt)}`}
                alt={item.headline ?? ''}
                className="h-auto max-w-full border"
                style={{ width: Number(item.size.split('x')[0]) }}
                data-testid="kit-banner"
              />
            )}
          </div>
        )}
        <div className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm" data-testid="kit-fixed">
          <p className="text-xs font-medium text-muted-foreground">{tr('Always added, cannot be changed')}</p>
          <p className="break-all font-mono text-xs">{item.link}</p>
          <p className="text-xs">
            {item.wording ?? tr('There is no risk wording for this language yet; ask your manager')}
          </p>
        </div>
        {item.problems.length > 0 && !withdrawn && (
          <Alert>
            <AlertDescription>
              <ul className="list-disc pl-4" data-testid="kit-problems">
                {item.problems.map((p) => (
                  <li key={p}>{tr(p)}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        {kit.approval && !item.mayLeave && item.status === 'PENDING' && (
          <p className="text-sm text-muted-foreground">
            {tr('Staff will look at it; you can use it once it is approved.')}
          </p>
        )}
        {!withdrawn && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!dirty || !!busy || over} onClick={save}>
              {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Save')}
            </Button>
            {item.aiWritten || item.type === 'banner' ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!!busy}
                onClick={() =>
                  run('rewrite', () =>
                    call(`/api/affiliate/content-kit/${item.id}`, 'POST', { action: 'rewrite' }),
                  )
                }
              >
                {busy === 'rewrite' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 h-4 w-4" />
                )}
                {tr('Write again with AI')}
              </Button>
            ) : null}
            {kit.approval && (item.status === 'DRAFT' || item.status === 'REJECTED') && (
              <Button
                size="sm"
                variant="outline"
                disabled={dirty || !!busy || item.problems.length > 0}
                onClick={() =>
                  run(
                    'submit',
                    () => call(`/api/affiliate/content-kit/${item.id}`, 'POST', { action: 'submit' }),
                    msg('Sent for approval'),
                  )
                }
              >
                <Send className="mr-2 h-4 w-4" />
                {tr('Send for approval')}
              </Button>
            )}
            {item.mayLeave && !dirty && item.type === 'text' && item.output && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copy(item.output as string).catch((e) => toast.error(tr(e.message)))}
                >
                  {copied ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                  {copied ? tr('Copied') : tr('Copy text')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    run('txt', async () => {
                      await use();
                      download(`${item.kind}.txt`, new Blob([item.output as string], { type: 'text/plain' }));
                    })
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  {tr('Download')}
                </Button>
              </>
            )}
            {item.mayLeave && !dirty && item.type === 'banner' && item.size && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!!busy}
                  onClick={() =>
                    run('png', async () =>
                      download(`banner-${item.size}.png`, await bannerPng(item.id, item.size as string)),
                    )
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  PNG
                </Button>
                <Button size="sm" variant="outline" asChild>
                  <a
                    href={`/api/affiliate/content-kit/${item.id}/banner?size=${item.size}&download=1`}
                    onClick={() => setTimeout(onChanged, 800)}
                  >
                    <Download className="mr-2 h-4 w-4" />
                    SVG
                  </a>
                </Button>
                {item.embed && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copy(item.embed as string).catch((e) => toast.error(tr(e.message)))}
                  >
                    <Copy className="mr-2 h-4 w-4" />
                    {tr('Copy embed code')}
                  </Button>
                )}
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy}
              aria-label={tr('Remove')}
              onClick={() =>
                run('remove', () => call(`/api/affiliate/content-kit/${item.id}`, 'DELETE'), msg('Removed'))
              }
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
        {item.uses > 0 && (
          <p className="text-xs text-muted-foreground">
            {item.uses === 1 ? tr('Used once') : tr('Used {n} times', { n: item.uses })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
