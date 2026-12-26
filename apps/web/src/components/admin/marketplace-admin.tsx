'use client';

/**
 * The public partner marketplace, for staff (MKP-1): whether it is published, its texts and
 * picture, the categories and filters visitors get, and the listings (offers and brands) in the
 * order shown, each with its own address, texts per language, texts for search engines and
 * picture. Nothing is public until staff publish it; a hidden listing says why it is hidden.
 */
import { PORTAL_LANGUAGES } from '@fb/i18n';
import {
  DIRECTORY_TEXTS,
  FILTER_LABELS,
  FILTERS,
  LISTING_TEXTS,
  slugFrom,
} from '@fb/shared/public-marketplace';
import { ArrowDown, ArrowUp, ExternalLink, ImagePlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

type Texts = Record<string, Record<string, string>>;
interface Category {
  key: string;
  label: Record<string, string>;
}
interface Settings {
  published: boolean;
  texts: Texts;
  categories: Category[];
  filters: string[];
  picture: boolean;
}
interface Listing {
  id: string;
  kind: 'offer' | 'brand';
  offerId: string | null;
  targetBrandId: string | null;
  target: string | null;
  slug: string;
  published: boolean;
  texts: Texts;
  categories: string[];
  showCountries: boolean;
  picture: boolean;
  hidden: string | null;
}
interface Data {
  settings: Settings;
  listings: Listing[];
  offers: { id: string; name: string; status: string; visibility: string }[];
  brands: { id: string; name: string; isActive: boolean; joinFromOtherBrands: string }[];
  canManage: boolean;
}

const LANGS = Object.entries(PORTAL_LANGUAGES) as [string, string][];
const get = (t: Texts, key: string, lang: string) => t[key]?.[lang] ?? '';
const put = (t: Texts, key: string, lang: string, v: string): Texts => ({
  ...t,
  [key]: { ...t[key], [lang]: v },
});

/** One tab per portal language, with a field for each text */
function TextFields({
  spec,
  texts,
  onChange,
  long,
  disabled,
  prefix,
}: {
  spec: Record<string, { max: number; label: string }>;
  texts: Texts;
  onChange: (t: Texts) => void;
  long: string[];
  disabled: boolean;
  prefix: string;
}) {
  return (
    <Tabs defaultValue="en">
      <TabsList>
        {LANGS.map(([code, name]) => (
          <TabsTrigger key={code} value={code}>
            {name}
          </TabsTrigger>
        ))}
      </TabsList>
      {LANGS.map(([code]) => (
        <TabsContent key={code} value={code} className="space-y-3">
          {code !== 'en' && (
            <p className="text-xs text-muted-foreground">Left empty, the English text is shown.</p>
          )}
          {Object.entries(spec).map(([key, s]) => {
            const v = get(texts, key, code);
            const id = `${prefix}-${key}-${code}`;
            return (
              <div key={key} className="space-y-1">
                <div className="flex justify-between gap-2 text-sm">
                  <Label htmlFor={id}>{s.label}</Label>
                  <span
                    className={`text-xs ${v.length > s.max ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {v.length}/{s.max}
                  </span>
                </div>
                {long.includes(key) ? (
                  <Textarea
                    id={id}
                    rows={key === 'body' ? 8 : 4}
                    value={v}
                    disabled={disabled}
                    onChange={(e) => onChange(put(texts, key, code, e.target.value))}
                  />
                ) : (
                  <Input
                    id={id}
                    value={v}
                    disabled={disabled}
                    onChange={(e) => onChange(put(texts, key, code, e.target.value))}
                  />
                )}
              </div>
            );
          })}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function PictureButtons({
  url,
  has,
  disabled,
  onDone,
}: {
  url: string;
  has: boolean;
  disabled: boolean;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    setBusy(true);
    const form = new FormData();
    form.set('file', file);
    const res = await fetch(url, { method: 'PUT', body: form });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(d.error ?? 'Upload failed');
    toast.success('Picture saved');
    onDone();
  }
  async function remove() {
    setBusy(true);
    await api(url, { method: 'DELETE' }).then(
      () => toast.success('Picture removed'),
      (e: Error) => toast.error(e.message),
    );
    setBusy(false);
    onDone();
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline" size="sm" disabled={disabled || busy}>
        <label className="cursor-pointer">
          <ImagePlus className="size-4" />
          {has ? 'Change picture' : 'Add picture'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="sr-only"
            disabled={disabled || busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) upload(f);
              e.target.value = '';
            }}
          />
        </label>
      </Button>
      {has && (
        <Button variant="ghost" size="sm" disabled={disabled || busy} onClick={remove}>
          <X className="size-4" />
          Remove picture
        </Button>
      )}
      <span className="text-xs text-muted-foreground">PNG, JPEG, GIF or WebP, at most 5 MB</span>
    </div>
  );
}

function SettingsCard({ data, reload }: { data: Data; reload: () => void }) {
  const [s, setS] = useState<Settings>(data.settings);
  const [saving, setSaving] = useState(false);
  useEffect(() => setS(data.settings), [data.settings]);
  const off = !data.canManage;

  async function save() {
    setSaving(true);
    try {
      await api('/api/admin/marketplace', {
        method: 'PUT',
        json: { published: s.published, texts: s.texts, categories: s.categories, filters: s.filters },
      });
      toast.success('Marketplace saved');
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSaving(false);
  }

  const setCat = (i: number, c: Category) =>
    setS({ ...s, categories: s.categories.map((x, j) => (j === i ? c : x)) });
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle>The public page</CardTitle>
          <CardDescription>
            What visitors see at /partners without signing in. Off until you publish it.
          </CardDescription>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href="/partners" target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" />
            Open the public page
          </a>
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center gap-3">
          <Switch
            id="mkp-published"
            checked={s.published}
            disabled={off}
            onCheckedChange={(v) => setS({ ...s, published: v })}
          />
          <Label htmlFor="mkp-published">Published: anyone can see it</Label>
        </div>
        <TextFields
          spec={DIRECTORY_TEXTS}
          texts={s.texts}
          onChange={(texts) => setS({ ...s, texts })}
          long={['intro']}
          disabled={off}
          prefix="mkp"
        />
        <div className="space-y-2">
          <Label>Picture at the top</Label>
          <PictureButtons
            url="/api/admin/marketplace/picture"
            has={s.picture}
            disabled={off}
            onDone={reload}
          />
        </div>
        <div className="space-y-2">
          <Label>Filters visitors get</Label>
          <div className="grid gap-2 @2xl:grid-cols-2">
            {FILTERS.map((f) => (
              <label key={f} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={s.filters.includes(f)}
                  disabled={off}
                  onCheckedChange={(v) =>
                    setS({ ...s, filters: v ? [...s.filters, f] : s.filters.filter((x) => x !== f) })
                  }
                />
                {FILTER_LABELS[f]}
              </label>
            ))}
          </div>
        </div>
        <div className="space-y-2">
          <Label>Categories</Label>
          <p className="text-xs text-muted-foreground">
            Shown on the cards and in the category filter, in this order. The key is part of the page address.
          </p>
          <ul className="space-y-2">
            {s.categories.map((c, i) => (
              <li key={i} className="flex items-end gap-2 rounded-lg border p-3" data-testid="mkp-category">
                <div className="grid min-w-0 flex-1 gap-2 @3xl:grid-cols-[8rem_1fr_1fr]">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor={`mkp-cat-${i}-key`} className="text-xs text-muted-foreground">
                      Key
                    </Label>
                    <Input
                      id={`mkp-cat-${i}-key`}
                      placeholder="prop-firms"
                      value={c.key}
                      disabled={off}
                      onChange={(e) => setCat(i, { ...c, key: e.target.value })}
                    />
                  </div>
                  {LANGS.map(([code, name]) => (
                    <div key={code} className="min-w-0 space-y-1">
                      <Label htmlFor={`mkp-cat-${i}-${code}`} className="text-xs text-muted-foreground">
                        Name ({name})
                      </Label>
                      <Input
                        id={`mkp-cat-${i}-${code}`}
                        value={c.label[code] ?? ''}
                        disabled={off}
                        onChange={(e) => setCat(i, { ...c, label: { ...c.label, [code]: e.target.value } })}
                      />
                    </div>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Remove category"
                  disabled={off}
                  onClick={() => setS({ ...s, categories: s.categories.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
          <Button
            variant="outline"
            size="sm"
            disabled={off}
            onClick={() => setS({ ...s, categories: [...s.categories, { key: '', label: { en: '' } }] })}
          >
            <Plus className="size-4" />
            Add category
          </Button>
        </div>
        {data.canManage && (
          <Button onClick={save} disabled={saving}>
            Save
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

const EMPTY: Omit<Listing, 'id' | 'target' | 'picture' | 'hidden'> = {
  kind: 'offer',
  offerId: null,
  targetBrandId: null,
  slug: '',
  published: false,
  texts: {},
  categories: [],
  showCountries: true,
};

function ListingEditor({
  data,
  listing,
  onClose,
  reload,
}: {
  data: Data;
  listing: Listing | 'new';
  onClose: () => void;
  reload: () => void;
}) {
  const isNew = listing === 'new';
  const [l, setL] = useState(isNew ? EMPTY : listing);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const json = {
      kind: l.kind,
      offerId: l.kind === 'offer' ? l.offerId : null,
      targetBrandId: l.kind === 'brand' ? l.targetBrandId : null,
      slug: l.slug,
      published: l.published,
      texts: l.texts,
      categories: l.categories,
      showCountries: l.showCountries,
    };
    try {
      if (isNew) await api('/api/admin/marketplace/listings', { method: 'POST', json });
      else await api(`/api/admin/marketplace/listings/${listing.id}`, { method: 'PUT', json });
      toast.success('Listing saved');
      reload();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setSaving(false);
  }

  const targets =
    l.kind === 'offer'
      ? data.offers.map((o) => ({
          id: o.id,
          name: `${o.name}${o.visibility === 'PRIVATE' ? ' (private)' : ''}${o.status !== 'ACTIVE' ? ` (${o.status.toLowerCase()})` : ''}`,
        }))
      : data.brands.map((b) => ({
          id: b.id,
          name: `${b.name}${b.joinFromOtherBrands === 'off' ? ' (joining off)' : ''}`,
        }));
  const target = l.kind === 'offer' ? l.offerId : l.targetBrandId;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isNew ? 'New listing' : 'Change listing'}</DialogTitle>
          <DialogDescription>
            An offer or a brand partners may join, with its own page at /partners/&lt;address&gt;.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label>What it lists</Label>
              <Select value={l.kind} onValueChange={(v) => setL({ ...l, kind: v as Listing['kind'] })}>
                <SelectTrigger className="w-full min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="offer">A network offer</SelectItem>
                  <SelectItem value="brand">A brand partners may join</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1">
              <Label>{l.kind === 'offer' ? 'Offer' : 'Brand'}</Label>
              <Select
                value={target ?? ''}
                onValueChange={(v) =>
                  setL(l.kind === 'offer' ? { ...l, offerId: v } : { ...l, targetBrandId: v })
                }
              >
                <SelectTrigger className="w-full min-w-0 [&>span]:truncate" aria-label="Target">
                  <SelectValue placeholder="Choose" />
                </SelectTrigger>
                <SelectContent>
                  {targets.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="mkp-slug">Page address</Label>
            <div className="flex gap-2">
              <span className="hidden self-center text-sm text-muted-foreground sm:inline">/partners/</span>
              <Input id="mkp-slug" value={l.slug} onChange={(e) => setL({ ...l, slug: e.target.value })} />
              <Button
                variant="outline"
                type="button"
                onClick={() =>
                  setL({
                    ...l,
                    slug: slugFrom(
                      get(l.texts, 'title', 'en') || targets.find((t) => t.id === target)?.name || '',
                    ),
                  })
                }
              >
                From title
              </Button>
            </div>
          </div>
          <TextFields
            spec={LISTING_TEXTS}
            texts={l.texts}
            onChange={(texts) => setL({ ...l, texts })}
            long={['summary', 'body', 'seoDescription']}
            disabled={false}
            prefix="mkl"
          />
          {data.settings.categories.length > 0 && (
            <div className="space-y-2">
              <Label>Categories</Label>
              <div className="flex flex-wrap gap-3">
                {data.settings.categories.map((c) => (
                  <label key={c.key} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={l.categories.includes(c.key)}
                      onCheckedChange={(v) =>
                        setL({
                          ...l,
                          categories: v ? [...l.categories, c.key] : l.categories.filter((x) => x !== c.key),
                        })
                      }
                    />
                    {c.label.en || c.key}
                  </label>
                ))}
              </div>
            </div>
          )}
          {l.kind === 'offer' && (
            <div className="flex items-center gap-3">
              <Switch
                id="mkp-countries"
                checked={l.showCountries}
                onCheckedChange={(v) => setL({ ...l, showCountries: v })}
              />
              <Label htmlFor="mkp-countries">Show the countries the offer takes</Label>
            </div>
          )}
          <div className="flex items-center gap-3">
            <Switch
              id="mkp-lpub"
              checked={l.published}
              onCheckedChange={(v) => setL({ ...l, published: v })}
            />
            <Label htmlFor="mkp-lpub">Published</Label>
          </div>
          {!isNew && (
            <div className="space-y-2">
              <Label>Picture</Label>
              <PictureButtons
                url={`/api/admin/marketplace/listings/${listing.id}/picture`}
                has={listing.picture}
                disabled={false}
                onDone={reload}
              />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={saving}>
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ListingsCard({ data, reload }: { data: Data; reload: () => void }) {
  const [editing, setEditing] = useState<Listing | 'new' | null>(null);
  const list = data.listings;

  async function move(i: number, by: number) {
    const ids = list.map((l) => l.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + by, 0, x as string);
    await api('/api/admin/marketplace/listings/order', { method: 'PUT', json: { ids } }).catch((e: Error) =>
      toast.error(e.message),
    );
    reload();
  }
  async function remove(l: Listing) {
    if (!window.confirm(`Take “${get(l.texts, 'title', 'en') || l.slug}” off the marketplace?`)) return;
    await api(`/api/admin/marketplace/listings/${l.id}`, { method: 'DELETE' }).then(
      () => toast.success('Listing removed'),
      (e: Error) => toast.error(e.message),
    );
    reload();
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle>Listings</CardTitle>
          <CardDescription>
            Offers and brands on the public page, in this order. Private, paused or archived offers, offers of
            advertisers that are not active and brands partners may not join are never shown.
          </CardDescription>
        </div>
        {data.canManage && (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" />
            Add listing
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is listed yet.</p>
        ) : (
          <ul className="divide-y">
            {list.map((l, i) => (
              <li
                key={l.id}
                className="flex flex-col gap-2 py-3 @2xl:flex-row @2xl:items-center"
                data-testid="mkp-listing"
                data-slug={l.slug}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium break-words">{get(l.texts, 'title', 'en') || l.target}</span>
                    <Badge variant="secondary">{l.kind === 'offer' ? 'Offer' : 'Brand'}</Badge>
                    {l.hidden ? (
                      <Badge variant="outline" data-testid="mkp-hidden">
                        Hidden: {l.hidden}
                      </Badge>
                    ) : (
                      <Badge data-testid="mkp-shown">Shown</Badge>
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    /partners/{l.slug} · {l.target ?? 'gone'}
                  </p>
                </div>
                {data.canManage && (
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Move down"
                      disabled={i === list.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Change listing"
                      onClick={() => setEditing(l)}
                    >
                      <Pencil className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label="Remove listing" onClick={() => remove(l)}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && (
        <ListingEditor
          key={editing === 'new' ? 'new' : editing.id}
          data={data}
          listing={editing === 'new' ? 'new' : (list.find((x) => x.id === editing.id) ?? editing)}
          onClose={() => setEditing(null)}
          reload={reload}
        />
      )}
    </Card>
  );
}

export function MarketplaceAdmin() {
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(() => {
    api<Data>('/api/admin/marketplace').then(setData, (e: Error) => toast.error(e.message));
  }, []);
  useEffect(load, []);
  return (
    <div className="@container space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Partner marketplace</h1>
        <p className="text-sm text-muted-foreground">
          A public directory where people find the programme, the brands they may join and the network offers,
          and apply. Every text, picture, address, category, filter and the order are yours to set.
        </p>
      </div>
      {!data ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <SettingsCard data={data} reload={load} />
          <ListingsCard data={data} reload={load} />
        </>
      )}
    </div>
  );
}
