'use client';

/**
 * Creatives (MKT-1, MKT-2), replacing Refferq's Resources: upload banners, videos, logos and
 * documents, write mailers and social posts (with {link} where the partner's link goes), say
 * which language, countries and landing page each is for, and see each one's results: banner
 * views and click-through rate, clicks, sign-ups, buyers, commission and EPC.
 */
import {
  CREATIVE_KIND_KEYS,
  CREATIVE_KINDS,
  type CreativeKindKey,
  isNewCreative,
  LANGUAGES,
  sizeLabel,
} from '@fb/shared/marketing';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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

interface Stat {
  clicks: number;
  uniqueClicks: number;
  signups: number;
  firstPurchases: number;
  revenueCents: number;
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
  landingPageId: string | null;
  landingPage: { name: string } | null;
  tags: string[];
  isActive: boolean;
  downloads: number;
  publishedAt: string | null;
  favourites: number;
  stats: Stat;
}
interface Data {
  creatives: Creative[];
  landingPages: { id: string; name: string; isActive: boolean }[];
}

const ACCEPT: Record<CreativeKindKey, string> = {
  BANNER: 'image/png,image/jpeg,image/gif,image/webp',
  SOCIAL: 'image/png,image/jpeg,image/gif,image/webp',
  MAILER: 'image/png,image/jpeg,image/gif,image/webp',
  VIDEO: 'video/mp4,video/webm',
  LOGO: 'image/png,image/jpeg,image/gif,image/webp,application/pdf,application/zip',
  DOCUMENT: 'image/png,image/jpeg,image/gif,image/webp,application/pdf,application/zip',
};
const PERIODS: [string, string, number][] = [
  ['7', 'Last 7 days', 7],
  ['30', 'Last 30 days', 30],
  ['90', 'Last 90 days', 90],
  ['365', 'Last 12 months', 365],
];

type Form = {
  kind: CreativeKindKey;
  name: string;
  description: string;
  externalUrl: string;
  subject: string;
  body: string;
  language: string;
  countries: string;
  landingPageId: string;
  tags: string;
  isActive: boolean;
};
const BLANK: Form = {
  kind: 'BANNER',
  name: '',
  description: '',
  externalUrl: '',
  subject: '',
  body: '',
  language: '',
  countries: '',
  landingPageId: '',
  tags: '',
  isActive: true,
};

export default function AdminCreativesPage() {
  const [data, setData] = useState<Data | null>(null);
  const [period, setPeriod] = useState('30');
  const [kind, setKind] = useState('');
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState<Creative | 'new' | null>(null);

  const load = useCallback(async () => {
    const days = PERIODS.find((p) => p[0] === period)?.[2] ?? 30;
    const q = new URLSearchParams({ days: String(days) });
    const res = await fetch(`/api/admin/creatives?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not load the creatives');
    setData(body);
  }, [period]);
  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(
    () => (data?.creatives ?? []).filter((c) => (!kind || c.kind === kind) && (hidden || c.isActive)),
    [data, kind, hidden],
  );

  async function setActive(c: Creative, isActive: boolean) {
    const res = await fetch(`/api/admin/creatives/${c.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isActive }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not change the creative');
    toast.success(isActive ? 'Shown to partners' : 'Hidden from partners; embedded banners keep working');
    await load();
  }

  async function remove(c: Creative) {
    if (
      !window.confirm(
        `Delete “${c.name}”? A creative with clicks or views is hidden instead, to keep its results.`,
      )
    )
      return;
    const res = await fetch(`/api/admin/creatives/${c.id}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not delete the creative');
    toast.success(body.hidden ? body.reason : 'Creative deleted');
    await load();
  }

  if (!data)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );

  const hiddenCount = data.creatives.filter((c) => !c.isActive).length;
  const select = 'h-9 rounded-md border bg-background px-3 text-sm';
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Creatives</h1>
          <p className="text-sm text-muted-foreground">
            What partners promote with. Their link is built into each one, so results are counted per
            creative.
          </p>
        </div>
        <Button onClick={() => setEditing('new')}>
          <Plus className="mr-1 h-4 w-4" /> Add creative
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Type" className={select} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All types</option>
          {CREATIVE_KIND_KEYS.map((k) => (
            <option key={k} value={k}>
              {CREATIVE_KINDS[k].label}
            </option>
          ))}
        </select>
        <select
          aria-label="Period"
          className={select}
          value={period}
          onChange={(e) => setPeriod(e.target.value)}
        >
          {PERIODS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        {hiddenCount > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            Show hidden ({hiddenCount})
          </label>
        )}
      </div>

      <Card>
        <CardContent className="overflow-x-auto pt-6">
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {data.creatives.length ? 'No creatives match.' : 'No creatives yet. Add the first one.'}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Creative</TableHead>
                  <TableHead className="text-right">Views</TableHead>
                  <TableHead className="text-right">Clicks</TableHead>
                  <TableHead className="text-right">Sign-ups</TableHead>
                  <TableHead className="text-right">Buyers</TableHead>
                  <TableHead className="text-right">EPC</TableHead>
                  <TableHead>Shown</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((c) => {
                  const size = sizeLabel(c.width, c.height);
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="min-w-56 whitespace-normal">
                        <div className="flex items-center gap-3">
                          <div className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/40">
                            {c.fileUrl && c.mimeType?.startsWith('image/') ? (
                              <img src={c.fileUrl} alt="" className="max-h-full max-w-full object-contain" />
                            ) : (
                              <FileText className="h-5 w-5 text-muted-foreground" />
                            )}
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="font-medium">{c.name}</div>
                            <div className="flex flex-wrap gap-1">
                              {isNewCreative(c.publishedAt) && <Badge>New</Badge>}
                              <Badge variant="secondary">{CREATIVE_KINDS[c.kind].label}</Badge>
                              {size && <Badge variant="outline">{size}</Badge>}
                              {c.language && (
                                <Badge variant="outline">{LANGUAGES[c.language] ?? c.language}</Badge>
                              )}
                              {c.countries.length > 0 && (
                                <Badge variant="outline" title={c.countries.join(', ')}>
                                  {c.countries.length} countr{c.countries.length === 1 ? 'y' : 'ies'}
                                </Badge>
                              )}
                            </div>
                            {c.landingPage && (
                              <div className="text-xs text-muted-foreground">To: {c.landingPage.name}</div>
                            )}
                            {(c.downloads > 0 || c.favourites > 0) && (
                              <div className="text-xs text-muted-foreground">
                                {[
                                  c.downloads > 0 && `${c.downloads} download${c.downloads === 1 ? '' : 's'}`,
                                  c.favourites > 0 && `favourite of ${c.favourites}`,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {c.stats.impressions}
                        {c.stats.clickRate != null && (
                          <div className="text-xs text-muted-foreground">
                            CTR {(c.stats.clickRate * 100).toFixed(1)}%
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.stats.clicks}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.stats.signups}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.stats.firstPurchases}</TableCell>
                      <TableCell
                        className="text-right tabular-nums"
                        title={`Commission ${money(c.stats.commissionCents)}`}
                      >
                        {c.stats.epcCents == null ? '—' : money(c.stats.epcCents)}
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={c.isActive}
                          onCheckedChange={(on) => setActive(c, on)}
                          aria-label={`Show ${c.name} to partners`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setEditing(c)}
                            aria-label={`Edit ${c.name}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => remove(c)}
                            aria-label={`Delete ${c.name}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        EPC is commission per click on links with the creative. Sign-ups and buyers count on the day they
        happen. Views and the click-through rate (CTR) are of banners placed with the embed code.
      </p>

      {editing && (
        <CreativeDialog
          creative={editing === 'new' ? null : editing}
          landingPages={data.landingPages}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

function CreativeDialog({
  creative,
  landingPages,
  onClose,
  onSaved,
}: {
  creative: Creative | null;
  landingPages: Data['landingPages'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<Form>(() =>
    creative
      ? {
          kind: creative.kind,
          name: creative.name,
          description: creative.description ?? '',
          externalUrl: creative.externalUrl ?? '',
          subject: creative.subject ?? '',
          body: creative.body ?? '',
          language: creative.language ?? '',
          countries: creative.countries.join(', '),
          landingPageId: creative.landingPageId ?? '',
          tags: creative.tags.join(', '),
          isActive: creative.isActive,
        }
      : BLANK,
  );
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof Form) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const text = f.kind === 'MAILER' || f.kind === 'SOCIAL';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const form = new FormData();
      for (const [k, v] of Object.entries(f)) form.set(k, String(v));
      if (file) form.set('file', file);
      const res = await fetch(creative ? `/api/admin/creatives/${creative.id}` : '/api/admin/creatives', {
        method: creative ? 'PATCH' : 'POST',
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? 'Could not save the creative');
      toast.success(creative ? 'Creative saved' : 'Creative added');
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{creative ? 'Edit creative' : 'Add a creative'}</DialogTitle>
          <DialogDescription>{CREATIVE_KINDS[f.kind].help}.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cr-kind">Type</Label>
              <select id="cr-kind" className={select} value={f.kind} onChange={set('kind')}>
                {CREATIVE_KIND_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {CREATIVE_KINDS[k].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cr-name">Name</Label>
              <Input id="cr-name" required maxLength={120} value={f.name} onChange={set('name')} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cr-desc">Description (optional)</Label>
            <Input id="cr-desc" maxLength={1000} value={f.description} onChange={set('description')} />
          </div>
          {f.kind === 'MAILER' && (
            <div className="grid gap-1.5">
              <Label htmlFor="cr-subject">Email subject</Label>
              <Input id="cr-subject" maxLength={200} value={f.subject} onChange={set('subject')} />
            </div>
          )}
          {text && (
            <div className="grid gap-1.5">
              <Label htmlFor="cr-body">{f.kind === 'MAILER' ? 'Email HTML' : 'Post text'}</Label>
              <Textarea
                id="cr-body"
                rows={f.kind === 'MAILER' ? 8 : 4}
                className={f.kind === 'MAILER' ? 'font-mono text-xs' : ''}
                value={f.body}
                onChange={set('body')}
              />
              <p className="text-xs text-muted-foreground">
                Write {'{link}'} where the partner’s link goes
                {f.kind === 'MAILER' ? ', e.g. <a href="{link}">Start a challenge</a>' : ''}.
              </p>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cr-file">
                {creative?.fileName
                  ? `Replace file (now ${creative.fileName})`
                  : text
                    ? 'Image (optional)'
                    : 'File'}
              </Label>
              <Input
                id="cr-file"
                type="file"
                accept={ACCEPT[f.kind]}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <p className="text-xs text-muted-foreground">Up to 25 MB.</p>
            </div>
            {!text && (
              <div className="grid gap-1.5">
                <Label htmlFor="cr-ext">Or a link to the file</Label>
                <Input
                  id="cr-ext"
                  placeholder="https://…"
                  maxLength={2048}
                  value={f.externalUrl}
                  onChange={set('externalUrl')}
                />
              </div>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cr-lang">Language</Label>
              <select id="cr-lang" className={select} value={f.language} onChange={set('language')}>
                <option value="">Any</option>
                {Object.entries(LANGUAGES).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cr-countries">Countries (empty = all)</Label>
              <Input
                id="cr-countries"
                placeholder="GB, DE, AE"
                value={f.countries}
                onChange={set('countries')}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cr-landing">Landing page</Label>
              <select
                id="cr-landing"
                className={select}
                value={f.landingPageId}
                onChange={set('landingPageId')}
              >
                <option value="">The website</option>
                {landingPages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.isActive ? '' : ' (hidden)'}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cr-tags">Tags (optional)</Label>
              <Input id="cr-tags" placeholder="summer, 2-step" value={f.tags} onChange={set('tags')} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={f.isActive} onCheckedChange={(on) => setF((x) => ({ ...x, isActive: on }))} />
            Shown to partners
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !f.name.trim()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
