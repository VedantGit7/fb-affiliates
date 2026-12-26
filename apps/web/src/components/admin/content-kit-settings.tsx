'use client';

/**
 * Content kit → settings (SPEC BEY-18): every rule staff may change, one card per section, each
 * saved on its own and audited. What cannot be changed is said, not offered: the tracking link and
 * the risk wording are always added, and forbidden claims are always looked for.
 */
import {
  BANNER_LAYOUT_LABEL,
  BANNER_LAYOUTS,
  type BannerTemplate,
  type ContentKitSettings,
  type ContentOffer,
  type ContentSection,
  contrast,
  LOGO_FILES,
  renderBanner,
} from '@fb/shared/content-kit';
import { ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { SaveButton, Toggle } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api, NumberField } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

export interface KitView {
  settings: ContentKitSettings;
  languages: string[];
  ai: { provider: string; model: string; live: boolean };
}

const LANGUAGE_NAME: Record<string, string> = { en: 'English', es: 'Spanish' };
export const languageName = (l: string) => LANGUAGE_NAME[l] ?? l;

/** A key from a name, not used by the others. */
function keyFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'item';
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}-${i}`;
  return k;
}

function useSave(onSaved: (v: KitView) => void) {
  const [busy, setBusy] = useState<ContentSection | null>(null);
  const save = async (section: ContentSection, value: unknown) => {
    setBusy(section);
    try {
      onSaved(
        await api<KitView>('/api/admin/content-kit/settings', { method: 'PUT', json: { section, value } }),
      );
      toast.success('Saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return { busy, save };
}

interface CardProps {
  view: KitView;
  canManage: boolean;
  onSaved: (v: KitView) => void;
}

export function RulesCard({ view, canManage, onSaved }: CardProps) {
  const s0 = view.settings;
  const [s, setS] = useState({
    enabled: s0.enabled,
    approval: s0.approval,
    dailyLimit: s0.dailyLimit,
    aiDailyLimit: s0.aiDailyLimit,
    instructions: s0.instructions,
    tones: s0.tones,
  });
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  return (
    <Card data-testid="kit-rules">
      <CardHeader>
        <CardTitle>Rules</CardTitle>
        <CardDescription>
          Whether partners can use the content kit, whether staff approve each piece first, how much each
          partner may make, and how the AI should write.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          id="kit-on"
          label="Content kit on"
          help="Partners see Content kit in their portal and can make ads, posts and banners."
          on={s.enabled}
          disabled={ro}
          onChange={(enabled) => setS({ ...s, enabled })}
        />
        <Toggle
          id="kit-approval"
          label="Staff approve each piece before it can be used"
          help="Until approved it cannot be copied, downloaded or embedded. An edit after approval needs approval again."
          on={s.approval}
          disabled={ro}
          onChange={(approval) => setS({ ...s, approval })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="kit-daily">Pieces a partner may make a day</Label>
            <NumberField
              id="kit-daily"
              value={s.dailyLimit}
              disabled={ro}
              onChange={(v) => setS({ ...s, dailyLimit: v ?? 0 })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="kit-ai-daily">AI requests a partner may make a day</Label>
            <NumberField
              id="kit-ai-daily"
              value={s.aiDailyLimit}
              disabled={ro}
              onChange={(v) => setS({ ...s, aiDailyLimit: v ?? 0 })}
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label>Tones partners can choose</Label>
          <div className="space-y-2">
            {s.tones.map((t, i) => (
              <div key={t.key} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto]" data-testid="kit-tone">
                <Input
                  aria-label={`Name of tone ${i + 1}`}
                  value={t.label}
                  disabled={ro}
                  onChange={(e) =>
                    setS({
                      ...s,
                      tones: s.tones.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                    })
                  }
                />
                <Input
                  aria-label={`How the AI writes in tone ${i + 1}`}
                  placeholder="How the AI should write"
                  value={t.guide}
                  disabled={ro}
                  onChange={(e) =>
                    setS({
                      ...s,
                      tones: s.tones.map((x, j) => (j === i ? { ...x, guide: e.target.value } : x)),
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove tone ${t.label}`}
                  disabled={ro || s.tones.length < 2}
                  onClick={() => setS({ ...s, tones: s.tones.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                <OtherNames
                  className="sm:col-span-3"
                  languages={view.languages}
                  of={t.label}
                  names={t.names}
                  disabled={ro}
                  onChange={(names) =>
                    setS({ ...s, tones: s.tones.map((x, j) => (j === i ? { ...x, names } : x)) })
                  }
                />
              </div>
            ))}
          </div>
          {!ro && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setS({
                  ...s,
                  tones: [
                    ...s.tones,
                    {
                      key: keyFor(
                        'tone',
                        s.tones.map((t) => t.key),
                      ),
                      label: 'New tone',
                      guide: '',
                    },
                  ],
                })
              }
            >
              Add a tone
            </Button>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="kit-instructions">Instructions for the AI</Label>
          <Textarea
            id="kit-instructions"
            rows={3}
            disabled={ro}
            placeholder="For example: mention that support answers in Spanish and English."
            value={s.instructions ?? ''}
            onChange={(e) => setS({ ...s, instructions: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            Added after our fixed rules; they never override them. The AI provider, model and monthly limit
            are in AI reports → Settings ({view.ai.provider === 'simulator' ? 'the simulator' : view.ai.model}
            ).
          </p>
        </div>
        {canManage && (
          <SaveButton busy={busy === 'rules'} onClick={() => save('rules', s)}>
            Save rules
          </SaveButton>
        )}
      </CardContent>
    </Card>
  );
}

export function ClaimsCard({ view, canManage, onSaved }: CardProps) {
  const [allowed, setAllowed] = useState(view.settings.allowedClaims);
  const [forbidden, setForbidden] = useState(view.settings.forbiddenClaims);
  const [lang, setLang] = useState('en');
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  return (
    <Card data-testid="kit-claims">
      <CardHeader>
        <CardTitle>What may and may not be said</CardTitle>
        <CardDescription>
          The AI writes only from the offer and the allowed claims; a number that is in neither is thrown
          away. Forbidden phrases are looked for in everything, including what partners type, in every
          language.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <Label htmlFor="kit-allowed">Allowed claims, one a line</Label>
            {view.languages.length > 1 && (
              <Pick
                label="Language of the claims"
                className="w-40"
                value={lang}
                options={view.languages.map((l) => ({ value: l, label: languageName(l) }))}
                onChange={setLang}
              />
            )}
          </div>
          <Textarea
            id="kit-allowed"
            rows={5}
            disabled={ro}
            value={(allowed[lang] ?? []).join('\n')}
            onChange={(e) =>
              setAllowed({
                ...allowed,
                [lang]: e.target.value.split('\n'),
              })
            }
          />
        </div>
        <div className="space-y-2">
          <Label>Forbidden phrases</Label>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {forbidden.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" data-testid="kit-forbidden">
                <Input
                  aria-label={`Forbidden phrase ${i + 1}`}
                  value={f.phrase}
                  disabled={ro}
                  onChange={(e) =>
                    setForbidden(forbidden.map((x, j) => (j === i ? { ...x, phrase: e.target.value } : x)))
                  }
                />
                <Input
                  aria-label={`Why phrase ${i + 1} is forbidden`}
                  placeholder="Why (shown to staff)"
                  value={f.why ?? ''}
                  disabled={ro}
                  onChange={(e) =>
                    setForbidden(forbidden.map((x, j) => (j === i ? { ...x, why: e.target.value } : x)))
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${f.phrase}`}
                  disabled={ro}
                  onClick={() => setForbidden(forbidden.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
          {!ro && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setForbidden([...forbidden, { phrase: '', why: null }])}
            >
              Add a forbidden phrase
            </Button>
          )}
        </div>
        {canManage && (
          <SaveButton
            busy={busy === 'claims'}
            onClick={() =>
              save('claims', {
                allowedClaims: Object.fromEntries(
                  Object.entries(allowed).map(([l, c]) => [l, c.map((x) => x.trim()).filter(Boolean)]),
                ),
                forbiddenClaims: forbidden.filter((f) => f.phrase.trim()),
              })
            }
          >
            Save claims
          </SaveButton>
        )}
      </CardContent>
    </Card>
  );
}

export function WordingCard({ view, canManage, onSaved }: CardProps) {
  const [rows, setRows] = useState(view.settings.riskWordings);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  return (
    <Card data-testid="kit-wording">
      <CardHeader>
        <CardTitle>Risk wording</CardTitle>
        <CardDescription>
          Added to every text and banner, after the partner’s words, in the piece’s language. A wording for a
          country wins over the one for every country. A language without wording cannot be used.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Alert>
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            The wording we put in is an example: have it written or checked by your lawyer.
          </AlertDescription>
        </Alert>
        <div className="space-y-3">
          {rows.map((w, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
            <div key={i} className="space-y-2 rounded-md border p-3" data-testid="kit-wording-row">
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label>Language</Label>
                  <Pick
                    label={`Language of wording ${i + 1}`}
                    className="w-36"
                    value={w.language}
                    options={[...new Set([...view.languages, w.language])].map((l) => ({
                      value: l,
                      label: languageName(l),
                    }))}
                    onChange={(language) => setRows(rows.map((x, j) => (j === i ? { ...x, language } : x)))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`kit-wording-country-${i}`}>Country (empty = every country)</Label>
                  <Input
                    id={`kit-wording-country-${i}`}
                    className="w-32 uppercase"
                    maxLength={2}
                    disabled={ro}
                    value={w.country ?? ''}
                    onChange={(e) =>
                      setRows(
                        rows.map((x, j) =>
                          j === i ? { ...x, country: e.target.value.toUpperCase() || null } : x,
                        ),
                      )
                    }
                  />
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="ml-auto"
                  aria-label={`Remove wording ${i + 1}`}
                  disabled={ro}
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <Textarea
                aria-label={`Risk wording ${i + 1}`}
                rows={2}
                disabled={ro}
                value={w.text}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
              />
            </div>
          ))}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRows([...rows, { language: 'en', country: null, text: '' }])}
            >
              Add a wording
            </Button>
            <SaveButton busy={busy === 'wording'} onClick={() => save('wording', { riskWordings: rows })}>
              Save risk wording
            </SaveButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function OffersCard({ view, canManage, onSaved }: CardProps) {
  const [offers, setOffers] = useState<ContentOffer[]>(view.settings.offers);
  const [lang, setLang] = useState('en');
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  const set = (i: number, o: Partial<ContentOffer>) =>
    setOffers(offers.map((x, j) => (j === i ? { ...x, ...o } : x)));
  return (
    <Card data-testid="kit-offers">
      <CardHeader>
        <CardTitle>Offers</CardTitle>
        <CardDescription>
          What partners can promote now. The AI writes from the offer’s text in the piece’s language (English
          when there is none). An offer that ends stops the pieces made for it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {view.languages.length > 1 && (
          <Pick
            label="Language of the offers’ texts"
            className="w-40"
            value={lang}
            options={view.languages.map((l) => ({ value: l, label: languageName(l) }))}
            onChange={setLang}
          />
        )}
        {offers.map((o, i) => (
          <div key={o.key} className="space-y-3 rounded-md border p-3" data-testid="kit-offer">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`offer-title-${i}`}>Title ({languageName(lang)})</Label>
                <Input
                  id={`offer-title-${i}`}
                  disabled={ro}
                  value={o.texts[lang]?.title ?? ''}
                  onChange={(e) =>
                    set(i, {
                      texts: {
                        ...o.texts,
                        [lang]: { title: e.target.value, details: o.texts[lang]?.details ?? '' },
                      },
                    })
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor={`offer-code-${i}`}>Promo code</Label>
                  <Input
                    id={`offer-code-${i}`}
                    disabled={ro}
                    value={o.code ?? ''}
                    onChange={(e) => set(i, { code: e.target.value || null })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`offer-until-${i}`}>Last day</Label>
                  <Input
                    id={`offer-until-${i}`}
                    type="date"
                    disabled={ro}
                    value={o.until ?? ''}
                    onChange={(e) => set(i, { until: e.target.value || null })}
                  />
                </div>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`offer-details-${i}`}>Details ({languageName(lang)})</Label>
              <Textarea
                id={`offer-details-${i}`}
                rows={2}
                disabled={ro}
                value={o.texts[lang]?.details ?? ''}
                onChange={(e) =>
                  set(i, {
                    texts: {
                      ...o.texts,
                      [lang]: { title: o.texts[lang]?.title ?? '', details: e.target.value },
                    },
                  })
                }
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Toggle
                id={`offer-active-${i}`}
                label="Partners can use it"
                on={o.active}
                disabled={ro}
                onChange={(active) => set(i, { active })}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={ro}
                onClick={() => setOffers(offers.filter((_, j) => j !== i))}
              >
                <Trash2 className="mr-1 h-4 w-4" /> Remove
              </Button>
            </div>
          </div>
        ))}
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setOffers([
                  ...offers,
                  {
                    key: keyFor(
                      'offer',
                      offers.map((o) => o.key),
                    ),
                    active: true,
                    code: null,
                    until: null,
                    texts: { en: { title: 'New offer', details: '' } },
                  },
                ])
              }
            >
              Add an offer
            </Button>
            <SaveButton
              busy={busy === 'offers'}
              onClick={() =>
                save('offers', {
                  offers: offers.map((o) => ({
                    ...o,
                    texts: Object.fromEntries(Object.entries(o.texts).filter(([, t]) => t.title.trim())),
                  })),
                })
              }
            >
              Save offers
            </SaveButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function KindsCard({ view, canManage, onSaved }: CardProps) {
  const [kinds, setKinds] = useState(view.settings.kinds);
  const [sizes, setSizes] = useState(view.settings.sizes);
  const [w, setW] = useState<number | null>(null);
  const [h, setH] = useState<number | null>(null);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  return (
    <Card data-testid="kit-kinds">
      <CardHeader>
        <CardTitle>Kinds of content and banner sizes</CardTitle>
        <CardDescription>
          A text’s limit counts everything that leaves: the partner’s words, the tracking link and the risk
          wording.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          {kinds.map((k, i) => (
            <div
              key={k.key}
              className="grid items-center gap-2 sm:grid-cols-[1fr_9rem_auto_auto]"
              data-testid="kit-kind"
            >
              <Input
                aria-label={`Name of kind ${i + 1}`}
                value={k.label}
                disabled={ro}
                onChange={(e) =>
                  setKinds(kinds.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
                }
              />
              {k.type === 'text' ? (
                <NumberField
                  aria-label={`Most characters for ${k.label}`}
                  value={k.maxChars}
                  disabled={ro}
                  onChange={(v) => setKinds(kinds.map((x, j) => (j === i ? { ...x, maxChars: v } : x)))}
                />
              ) : (
                <span className="text-sm text-muted-foreground">Banner</span>
              )}
              <Toggle
                id={`kind-on-${k.key}`}
                label="Offered"
                on={k.enabled}
                disabled={ro}
                onChange={(enabled) => setKinds(kinds.map((x, j) => (j === i ? { ...x, enabled } : x)))}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${k.label}`}
                disabled={ro}
                onClick={() => setKinds(kinds.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
              <OtherNames
                className="sm:col-span-4"
                languages={view.languages}
                of={k.label}
                names={k.names}
                disabled={ro}
                onChange={(names) => setKinds(kinds.map((x, j) => (j === i ? { ...x, names } : x)))}
              />
            </div>
          ))}
          {!ro && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setKinds([
                  ...kinds,
                  {
                    key: keyFor(
                      'text',
                      kinds.map((k) => k.key),
                    ),
                    label: 'New kind of text',
                    type: 'text',
                    maxChars: 1000,
                    enabled: true,
                  },
                ])
              }
            >
              Add a kind of text
            </Button>
          )}
        </div>
        <div className="space-y-2">
          <Label>Banner sizes (pixels)</Label>
          <div className="flex flex-wrap gap-2">
            {sizes.map((s, i) => (
              <span
                key={`${s.w}x${s.h}`}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
                data-testid="kit-size"
              >
                {s.w}×{s.h}
                {!ro && (
                  <button
                    type="button"
                    aria-label={`Remove size ${s.w}×${s.h}`}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setSizes(sizes.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          {!ro && (
            <div className="flex flex-wrap items-center gap-2">
              <NumberField
                aria-label="New size: width"
                placeholder="Width"
                className="w-24"
                value={w}
                onChange={setW}
              />
              <span>×</span>
              <NumberField
                aria-label="New size: height"
                placeholder="Height"
                className="w-24"
                value={h}
                onChange={setH}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!w || !h}
                onClick={() => {
                  if (w && h && !sizes.some((s) => s.w === w && s.h === h)) setSizes([...sizes, { w, h }]);
                  setW(null);
                  setH(null);
                }}
              >
                Add the size
              </Button>
            </div>
          )}
        </div>
        {canManage && (
          <SaveButton busy={busy === 'kinds'} onClick={() => save('kinds', { kinds, sizes })}>
            Save kinds and sizes
          </SaveButton>
        )}
      </CardContent>
    </Card>
  );
}

const SAMPLE = {
  headline: 'Pass two steps and trade a funded account',
  cta: 'Start now',
  link: 'https://track.example.com/r/PARTNER',
};

export function BannerPreview({
  template,
  w,
  h,
  wording,
}: {
  template: BannerTemplate;
  w: number;
  h: number;
  wording: string;
}) {
  const src = useMemo(() => {
    const { svg } = renderBanner({ w, h, template, ...SAMPLE, wording, logoHref: LOGO_FILES[template.logo] });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [template, w, h, wording]);
  // biome-ignore lint/performance/noImgElement: an SVG we drew, shown as it is
  return (
    <img
      src={src}
      alt={`${template.name} at ${w}×${h}`}
      className="h-auto max-w-full border"
      style={{ width: w }}
    />
  );
}

export function TemplatesCard({ view, canManage, onSaved }: CardProps) {
  const [templates, setTemplates] = useState(view.settings.templates);
  const { busy, save } = useSave(onSaved);
  const ro = !canManage;
  const wording = view.settings.riskWordings.find((w) => w.language === 'en' && !w.country)?.text ?? '';
  const set = (i: number, t: Partial<BannerTemplate>) =>
    setTemplates(templates.map((x, j) => (j === i ? { ...x, ...t } : x)));
  const COLOURS = [
    ['background', 'Background'],
    ['text', 'Text'],
    ['accent', 'Button'],
    ['accentText', 'Button text'],
  ] as const;
  return (
    <Card data-testid="kit-templates">
      <CardHeader>
        <CardTitle>Banner templates</CardTitle>
        <CardDescription>
          Banners are drawn from these templates, never by an image model. The logo is our registered file,
          only scaled. Text must stand out from its background (contrast of at least 4.5).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {templates.map((t, i) => {
          const low = contrast(t.background, t.text) < 4.5 || contrast(t.accent, t.accentText) < 4.5;
          return (
            <div key={t.key} className="space-y-3 rounded-md border p-3" data-testid="kit-template">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label htmlFor={`tpl-name-${i}`}>Name</Label>
                  <Input
                    id={`tpl-name-${i}`}
                    className="w-44"
                    disabled={ro}
                    value={t.name}
                    onChange={(e) => set(i, { name: e.target.value })}
                  />
                </div>
                <OtherNames
                  languages={view.languages}
                  of={t.name}
                  names={t.names}
                  disabled={ro}
                  onChange={(names) => set(i, { names })}
                />
                <div className="space-y-1">
                  <Label>Layout</Label>
                  <Pick
                    label={`Layout of ${t.name}`}
                    className="w-48"
                    value={t.layout}
                    options={BANNER_LAYOUTS.map((l) => ({ value: l, label: BANNER_LAYOUT_LABEL[l] }))}
                    onChange={(layout) => set(i, { layout })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Logo</Label>
                  <Pick
                    label={`Logo of ${t.name}`}
                    className="w-36"
                    value={t.logo}
                    options={[
                      { value: 'navy', label: 'Navy logo' },
                      { value: 'white', label: 'White logo' },
                    ]}
                    onChange={(logo) => set(i, { logo })}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                {COLOURS.map(([k, label]) => (
                  <div key={k} className="space-y-1">
                    <Label htmlFor={`tpl-${k}-${i}`}>{label}</Label>
                    <div className="flex items-center gap-1">
                      <input
                        type="color"
                        aria-label={`${label} colour picker of ${t.name}`}
                        disabled={ro}
                        value={t[k]}
                        className="h-9 w-9 cursor-pointer rounded border"
                        onChange={(e) => set(i, { [k]: e.target.value.toUpperCase() })}
                      />
                      <Input
                        id={`tpl-${k}-${i}`}
                        className="w-24 font-mono"
                        disabled={ro}
                        value={t[k]}
                        onChange={(e) => set(i, { [k]: e.target.value })}
                      />
                    </div>
                  </div>
                ))}
              </div>
              {low && (
                <p className="text-sm text-destructive" data-testid="kit-contrast">
                  The text does not stand out enough from its background.
                </p>
              )}
              {[t.background, t.text, t.accent, t.accentText].every((c) => /^#[0-9a-f]{6}$/i.test(c)) && (
                <div className="flex flex-wrap items-start gap-3">
                  <BannerPreview template={t} w={300} h={250} wording={wording} />
                  <BannerPreview template={t} w={728} h={90} wording={wording} />
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Toggle
                  id={`tpl-active-${i}`}
                  label="Partners can use it"
                  on={t.active}
                  disabled={ro}
                  onChange={(active) => set(i, { active })}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={ro || templates.length < 2}
                  onClick={() => setTemplates(templates.filter((_, j) => j !== i))}
                >
                  <Trash2 className="mr-1 h-4 w-4" /> Remove
                </Button>
              </div>
            </div>
          );
        })}
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setTemplates([
                  ...templates,
                  {
                    ...(templates[0] as BannerTemplate),
                    key: keyFor(
                      'template',
                      templates.map((t) => t.key),
                    ),
                    name: 'New template',
                  },
                ])
              }
            >
              Add a template
            </Button>
            <SaveButton busy={busy === 'templates'} onClick={() => save('templates', { templates })}>
              Save templates
            </SaveButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function FixedRulesNote() {
  return (
    <Alert>
      <ShieldCheck className="h-4 w-4" />
      <AlertTitle>Always, whatever the settings</AlertTitle>
      <AlertDescription>
        Every text and banner leaves with the partner’s tracking link and the risk wording for its language
        and country, added after the partner’s words, so they cannot be edited out. Forbidden phrases are
        looked for in every save, and what the AI writes is checked before the partner sees it.
      </AlertDescription>
    </Alert>
  );
}

/** The name shown to partners in each portal language besides English (empty = the English one). */
function OtherNames({
  languages,
  of,
  names,
  disabled,
  onChange,
  className,
}: {
  languages: string[];
  of: string;
  names: Record<string, string> | undefined;
  disabled: boolean;
  onChange: (names: Record<string, string>) => void;
  className?: string;
}) {
  const others = languages.filter((l) => l !== 'en');
  if (!others.length) return null;
  return (
    <div className={`flex flex-wrap gap-2 ${className ?? ''}`}>
      {others.map((l) => (
        <div key={l} className="flex min-w-0 items-center gap-2">
          <span className="text-xs text-muted-foreground">{languageName(l)}</span>
          <Input
            className="w-full min-w-0 sm:w-56"
            aria-label={`${of} in ${languageName(l)}`}
            placeholder={`In ${languageName(l)}`}
            disabled={disabled}
            value={names?.[l] ?? ''}
            onChange={(e) => onChange({ ...names, [l]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );
}
