'use client';

/**
 * Smart links (TRK-11): one link that sends visitors to different landing pages by country, device
 * and language, and splits them between pages by weight. The same list and editor serve staff (the
 * programme's smart links, offered to every partner) and partners (those, plus their own), with
 * the results of each page.
 */
import { msg } from '@fb/i18n';
import { countryNameIn } from '@fb/shared/countries';
import { LANGUAGES } from '@fb/shared/marketing';
import {
  DEVICE_KEYS,
  DEVICES,
  describeConditions,
  MAX_SMART_PAGES,
  MAX_SMART_RULES,
  matchesEveryone,
  smartRulesProblem,
  weightShare,
} from '@fb/shared/smart-links';
import { ArrowDown, ArrowUp, Copy, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { CountryMultiSelect } from '@/components/country-select';
import { useT } from '@/components/i18n';
import { AnalyticsButton, partnerAnalytics, QrButton } from '@/components/link-tools';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import type { SmartLinkView } from '@/lib/smart-links';

/** A page from the landing-page catalogue, for the editor's list. */
export interface PageChoice {
  id: string;
  name: string;
  url: string;
  isActive?: boolean;
}

const PERIODS: [string, string, number][] = [
  ['7', msg('Last 7 days'), 7],
  ['30', msg('Last 30 days'), 30],
  ['90', msg('Last 90 days'), 90],
];
const percent = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? msg('Something went wrong. Try again.'));
  return json;
}

export function SmartLinksCard({
  base,
  pages,
  website,
  linkFor,
  partnerId,
  onChange,
  onEdited,
}: {
  /** The API behind the list: the programme's, the signed-in partner's, or one partner's for staff */
  base: string;
  pages: PageChoice[];
  /** Where links go when nothing else is chosen */
  website: string;
  /** The partner's link with a smart link in it; staff see only the code */
  linkFor?: (code: string) => string;
  /** Staff looking at this partner: the same list, not to change */
  partnerId?: string;
  /** Tells the page that the list changed (the link builder offers the same smart links) */
  onChange?: (links: SmartLinkView[]) => void;
  /** Called after one was saved or removed (staff see which landing pages are used) */
  onEdited?: () => void;
}) {
  const tr = useT();
  const staff = !linkFor;
  const [period, setPeriod] = useState('30');
  const [data, setData] = useState<{ smartLinks: SmartLinkView[]; canEdit: boolean } | null>(null);
  const [editing, setEditing] = useState<SmartLinkView | 'new' | null>(null);

  const load = useCallback(async () => {
    const days = PERIODS.find((p) => p[0] === period)?.[2] ?? 30;
    const q = new URLSearchParams({ days: String(days) });
    const res = await fetch(`${base}?${q}`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(tr(body.error) || tr('Could not load the smart links'));
    setData({ smartLinks: body.smartLinks, canEdit: body.canEdit !== false });
    onChange?.(body.smartLinks);
  }, [base, period, onChange]);
  useEffect(() => {
    load();
  }, [load]);

  async function setActive(l: SmartLinkView, isActive: boolean) {
    try {
      await send(`${base}/${l.id}`, 'PATCH', { isActive });
      toast.success(isActive ? tr('Smart link on') : tr('Smart link off: its links go to their usual page'));
      await load();
    } catch (err) {
      toast.error(tr((err as Error).message));
    }
  }
  async function remove(l: SmartLinkView) {
    if (
      !window.confirm(
        tr('Remove “{name}”? One that was used is turned off instead, to keep its results.', {
          name: l.name,
        }),
      )
    )
      return;
    try {
      const r = await send(`${base}/${l.id}`, 'DELETE');
      onEdited?.();
      toast.success(
        r.removed ? tr('Smart link removed') : tr('It was used, so it was turned off and its results kept'),
      );
      await load();
    } catch (err) {
      toast.error(tr((err as Error).message));
    }
  }

  return (
    <Card id="smart-links">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
          <CardTitle className="text-base">{tr('Smart links')}</CardTitle>
          <CardDescription>
            {tr(
              'One link that sends visitors to different pages by country, device or language, or splits them between pages to see which works best.{staff}',
              { staff: staff ? tr(' Every partner can use these in their links.') : '' },
            )}
          </CardDescription>
        </div>
        {data?.canEdit && (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus className="mr-1 h-4 w-4" /> {tr('Add smart link')}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!data ? (
          <Skeleton className="h-24 w-full" />
        ) : data.smartLinks.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tr('No smart links yet.')}</p>
        ) : (
          <>
            <select
              aria-label={tr('Smart link results for')}
              className="h-8 rounded-md border bg-background px-2 text-sm"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
            >
              {PERIODS.map(([k, l]) => (
                <option key={k} value={k}>
                  {tr(l)}
                </option>
              ))}
            </select>
            {data.smartLinks.map((l) => (
              <SmartLinkRow
                key={l.id}
                l={l}
                website={website}
                link={linkFor?.(l.code)}
                partnerId={partnerId}
                // Partners change their own; the programme's are staff's
                editable={data.canEdit && (staff || !l.programme)}
                onEdit={() => setEditing(l)}
                onRemove={() => remove(l)}
                onActive={(on) => setActive(l, on)}
              />
            ))}
            <p className="text-xs text-muted-foreground">
              {tr(
                'Sign-ups and buyers count with the click that brought them. The percentage is sign-ups per unique click; with few clicks it says little about which page is better.',
              )}
            </p>
          </>
        )}
      </CardContent>
      {editing && (
        <SmartLinkDialog
          base={base}
          link={editing === 'new' ? null : editing}
          pages={pages}
          website={website}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            onEdited?.();
            await load();
          }}
        />
      )}
    </Card>
  );
}

function SmartLinkRow({
  l,
  website,
  link,
  partnerId,
  editable,
  onEdit,
  onRemove,
  onActive,
}: {
  l: SmartLinkView;
  website: string;
  link?: string;
  partnerId?: string;
  editable: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onActive: (on: boolean) => void;
}) {
  const tr = useT();
  return (
    <section aria-label={l.name} className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 break-words font-medium">{l.name}</h3>
            {link && (
              <Badge variant="outline">
                {l.programme ? tr('Ready-made') : partnerId ? tr('Partner’s own') : tr('Yours')}
              </Badge>
            )}
            {!l.isActive && <Badge variant="secondary">{tr('Off')}</Badge>}
          </div>
          {l.description && <p className="text-sm text-muted-foreground">{tr(l.description)}</p>}
          {!link && (
            <p className="text-xs text-muted-foreground">
              {tr.rich('Partners choose it in their link builder. In a link it is <span>sl={code}</span>', {
                span: (c) => <span className="font-mono">{c}</span>,
                code: l.code,
              })}
            </p>
          )}
        </div>
        {editable && (
          <div className="flex items-center gap-1">
            <Switch checked={l.isActive} onCheckedChange={onActive} aria-label={`${l.name} on`} />
            <Button
              size="sm"
              variant="ghost"
              onClick={onEdit}
              aria-label={tr('Edit {name}', { name: l.name })}
            >
              <Pencil className="h-3 w-3" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onRemove}
              aria-label={tr('Remove {name}', { name: l.name })}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>
      {link && l.isActive && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{link}</code>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              navigator.clipboard.writeText(link);
              toast.success(tr('Smart link copied'));
            }}
            aria-label={tr('Copy the link {name}', { name: l.name })}
          >
            <Copy className="h-3 w-3" />
          </Button>
          <QrButton value={link} name={l.name} />
          {l.other && (
            <AnalyticsButton
              scope={{ smartLink: l.id }}
              title={l.name}
              iconOnly
              source={partnerId && partnerAnalytics(partnerId)}
            />
          )}
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{tr('Page')}</TableHead>
            {l.other && (
              <>
                <TableHead className="text-right">{tr('Clicks')}</TableHead>
                <TableHead className="text-right">{tr('Sign-ups')}</TableHead>
                <TableHead className="text-right">{tr('Buyers')}</TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {l.rules.map((r, i) => (
            <Fragment key={r.id}>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={4} className="whitespace-normal py-1.5 text-xs font-medium">
                  {i + 1}. {describeConditions(r, (c) => countryNameIn(c, tr.locale), i === 0, tr)}
                </TableCell>
              </TableRow>
              {r.targets.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="whitespace-normal text-muted-foreground">
                    {tr('Its page was removed, so these visitors go on to the next rule.')}
                  </TableCell>
                </TableRow>
              )}
              {r.targets.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="max-w-64 whitespace-normal [overflow-wrap:anywhere]">
                    <span title={t.page?.url ?? t.url ?? website}>
                      {t.page?.name ?? t.url ?? tr('The website')}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {tr('{weight} of visitors', { weight: percent(weightShare(t.weight, r.targets)) })}
                    </span>
                    {t.page && !t.page.isActive && (
                      <span className="block text-xs text-muted-foreground">
                        {tr('Hidden, so visitors are not sent here')}
                      </span>
                    )}
                  </TableCell>
                  {t.results && <ResultCells r={t.results} />}
                </TableRow>
              ))}
            </Fragment>
          ))}
          {l.other && l.other.clicks > 0 && (
            <TableRow>
              <TableCell className="whitespace-normal text-muted-foreground">
                {tr('No rule matched, or a page taken out since')}
              </TableCell>
              <ResultCells r={l.other} />
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  );
}

function ResultCells({ r }: { r: NonNullable<SmartLinkView['other']> }) {
  const tr = useT();
  return (
    <>
      <TableCell
        className="text-right tabular-nums"
        title={tr('{uniqueClicks} unique', { uniqueClicks: r.uniqueClicks })}
      >
        {r.clicks}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {r.signups}
        {r.uniqueClicks > 0 && (
          <span className="block text-xs text-muted-foreground">{percent(r.signups / r.uniqueClicks)}</span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">{r.buyers}</TableCell>
    </>
  );
}

// ─── Editor ──────────────────────────────────────────────────────

interface PageForm {
  key: string;
  id?: string;
  /** '' = the website, 'custom' = the address below, else a catalogue page */
  choice: string;
  url: string;
  weight: string;
}
interface RuleForm {
  key: string;
  id?: string;
  countries: string[];
  devices: string[];
  languages: string[];
  targets: PageForm[];
}
const newKey = () => Math.random().toString(36).slice(2);
const newPage = (): PageForm => ({ key: newKey(), choice: '', url: '', weight: '50' });
const newRule = (): RuleForm => ({
  key: newKey(),
  countries: [],
  devices: [],
  languages: [],
  targets: [{ ...newPage(), weight: '100' }],
});

function SmartLinkDialog({
  base,
  link,
  pages,
  website,
  onClose,
  onSaved,
}: {
  base: string;
  link: SmartLinkView | null;
  pages: PageChoice[];
  website: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const id = useId();
  const [name, setName] = useState(link?.name ?? '');
  const [description, setDescription] = useState(link?.description ?? '');
  const [rules, setRules] = useState<RuleForm[]>(() =>
    link
      ? link.rules.map((r) => ({
          key: r.id,
          id: r.id,
          countries: r.countries,
          devices: r.devices,
          languages: r.languages,
          // A rule whose page was removed starts with a new one to choose
          targets: r.targets.length
            ? r.targets.map((t) => ({
                key: t.id,
                id: t.id,
                choice: t.landingPageId ?? (t.url ? 'custom' : ''),
                url: t.url ?? '',
                weight: String(t.weight),
              }))
            : [newPage()],
        }))
      : [newRule()],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Pages the link already uses stay in the list even when they are hidden since
  const known = new Map(pages.map((p) => [p.id, p]));
  for (const t of link?.rules.flatMap((r) => r.targets) ?? [])
    if (t.landingPageId && t.page && !known.has(t.landingPageId))
      known.set(t.landingPageId, { id: t.landingPageId, ...t.page });

  const change = (key: string, p: Partial<RuleForm>) =>
    setRules((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const changePage = (r: RuleForm, key: string, p: Partial<PageForm>) =>
    change(r.key, { targets: r.targets.map((t) => (t.key === key ? { ...t, ...p } : t)) });
  const move = (i: number, by: number) =>
    setRules((all) => {
      const next = [...all];
      const [r] = next.splice(i, 1);
      next.splice(i + by, 0, r as RuleForm);
      return next;
    });
  /** A new rule goes before the rule for everyone, which has to be last. */
  const addRule = () =>
    setRules((all) => {
      const last = all.at(-1);
      return last && matchesEveryone(last) ? [...all.slice(0, -1), newRule(), last] : [...all, newRule()];
    });

  const body = rules.map((r) => ({
    ...(r.id && { id: r.id }),
    countries: r.countries,
    devices: r.devices,
    languages: r.languages,
    targets: r.targets.map((t) => ({
      ...(t.id && { id: t.id }),
      ...(t.choice === 'custom' ? { url: t.url.trim() } : t.choice ? { landingPageId: t.choice } : {}),
      weight: t.weight.trim() === '' ? Number.NaN : Number(t.weight),
    })),
  }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const blankUrl = rules.findIndex((r) => r.targets.some((t) => t.choice === 'custom' && !t.url.trim()));
    const badShare = body.findIndex((r) =>
      r.targets.some((t) => !Number.isInteger(t.weight) || t.weight < 0),
    );
    const problem =
      blankUrl >= 0
        ? tr('Rule {blankUrl}: type the address of the page', { blankUrl: blankUrl + 1 })
        : badShare >= 0
          ? tr('Rule {badShare}: a share is a whole number, 0 or more', { badShare: badShare + 1 })
          : smartRulesProblem(body);
    setError(problem);
    if (problem) return;
    setSaving(true);
    try {
      await send(link ? `${base}/${link.id}` : base, link ? 'PATCH' : 'POST', {
        name,
        description,
        rules: body,
      });
      toast.success(link ? tr('Smart link saved') : tr('Smart link added'));
      onSaved();
    } catch (err) {
      setError(tr((err as Error).message));
    } finally {
      setSaving(false);
    }
  }

  const select = 'h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{link ? tr('Edit smart link') : tr('Add a smart link')}</DialogTitle>
          <DialogDescription>
            {tr(
              'Rules are read from the top, and the first one that fits the visitor decides. A rule with nothing chosen fits everyone.',
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-name`}>{tr('Name')}</Label>
              <Input
                id={`${id}-name`}
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-desc`}>{tr('Description (optional)')}</Label>
              <Input
                id={`${id}-desc`}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>

          {rules.map((r, i) => {
            const rid = `${id}-${r.key}`;
            const n = i + 1;
            const weights = r.targets.map((t) => ({ weight: Number(t.weight) || 0 }));
            return (
              <fieldset key={r.key} className="space-y-3 rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">{tr('Rule {n}', { n })}</legend>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                    {describeConditions(r, (c) => countryNameIn(c, tr.locale), rules.length === 1, tr)}
                  </p>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                      aria-label={tr('Move rule {n} up', { n })}
                    >
                      <ArrowUp className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={i === rules.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={tr('Move rule {n} down', { n })}
                    >
                      <ArrowDown className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={rules.length === 1}
                      onClick={() => setRules((all) => all.filter((x) => x.key !== r.key))}
                      aria-label={tr('Remove rule {n}', { n })}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid content-start gap-1.5">
                    <Label htmlFor={`${rid}-countries`}>{tr('Countries')}</Label>
                    <CountryMultiSelect
                      id={`${rid}-countries`}
                      value={r.countries}
                      onChange={(countries) => change(r.key, { countries })}
                      placeholder={r.countries.length ? tr('Add a country') : tr('Any country')}
                    />
                  </div>
                  <div className="grid content-start gap-1.5">
                    <Label htmlFor={`${rid}-languages`}>{tr('Browser languages')}</Label>
                    <select
                      id={`${rid}-languages`}
                      className={select}
                      value=""
                      onChange={(e) =>
                        e.target.value && change(r.key, { languages: [...r.languages, e.target.value] })
                      }
                    >
                      <option value="">
                        {r.languages.length ? tr('Add a language') : tr('Any language')}
                      </option>
                      {Object.entries(LANGUAGES)
                        .filter(([k]) => !r.languages.includes(k))
                        .map(([k, l]) => (
                          <option key={k} value={k}>
                            {tr(l)}
                          </option>
                        ))}
                    </select>
                    {r.languages.length > 0 && (
                      <ul className="flex flex-wrap gap-1.5" aria-label={tr('Chosen languages')}>
                        {r.languages.map((l) => (
                          <li
                            key={l}
                            className="inline-flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs font-medium"
                          >
                            {tr(LANGUAGES[l] ?? l)}
                            <button
                              type="button"
                              className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              onClick={() => change(r.key, { languages: r.languages.filter((x) => x !== l) })}
                              aria-label={tr('Remove {name}', { name: tr(LANGUAGES[l] ?? l) })}
                            >
                              <X className="size-3" aria-hidden />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <legend className="mb-1.5 text-sm font-medium">{tr('Devices (none ticked = any)')}</legend>
                  {DEVICE_KEYS.map((d) => (
                    <label key={d} htmlFor={`${rid}-${d}`} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        id={`${rid}-${d}`}
                        checked={r.devices.includes(d)}
                        onCheckedChange={(on) =>
                          change(r.key, {
                            devices: on === true ? [...r.devices, d] : r.devices.filter((x) => x !== d),
                          })
                        }
                      />
                      {tr(DEVICES[d])}
                    </label>
                  ))}
                </fieldset>

                <div className="space-y-2">
                  <p className="text-sm font-medium">
                    {r.targets.length > 1 ? tr('Split between these pages') : tr('Goes to')}
                  </p>
                  {r.targets.map((t, j) => (
                    <div key={t.key} className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1 basis-56 space-y-2">
                        <select
                          aria-label={tr('Rule {n}, page {j}', { n, j: j + 1 })}
                          className={select}
                          value={t.choice}
                          onChange={(e) => changePage(r, t.key, { choice: e.target.value })}
                        >
                          <option value="">{tr('The website ({website})', { website })}</option>
                          {[...known.values()].map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                              {p.isActive === false ? tr(' (hidden)') : ''}
                            </option>
                          ))}
                          <option value="custom">{tr('Another address…')}</option>
                        </select>
                        {t.choice === 'custom' && (
                          <Input
                            aria-label={tr('Rule {n}, address of page {j}', { n, j: j + 1 })}
                            placeholder="https://"
                            maxLength={2048}
                            value={t.url}
                            onChange={(e) => changePage(r, t.key, { url: e.target.value })}
                          />
                        )}
                      </div>
                      {r.targets.length > 1 && (
                        <div className="flex items-center gap-2 self-start">
                          <Input
                            aria-label={tr('Rule {n}, share of page {j}', { n, j: j + 1 })}
                            className="w-20 text-right"
                            type="number"
                            min={0}
                            max={1000}
                            value={t.weight}
                            onChange={(e) => changePage(r, t.key, { weight: e.target.value })}
                          />
                          <span className="w-12 text-right text-sm tabular-nums text-muted-foreground">
                            {percent(weightShare(Number(t.weight) || 0, weights))}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              change(r.key, { targets: r.targets.filter((x) => x.key !== t.key) })
                            }
                            aria-label={tr('Rule {n}, remove page {j}', { n, j: j + 1 })}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                  {r.targets.length < MAX_SMART_PAGES && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={tr('Rule {n}, add a page to split with', { n })}
                      onClick={() =>
                        change(r.key, {
                          // The new page starts with an equal share
                          targets: [...r.targets, { ...newPage(), weight: r.targets.at(-1)?.weight || '50' }],
                        })
                      }
                    >
                      <Plus className="mr-1 h-3 w-3" /> {tr('Split with another page')}
                    </Button>
                  )}
                </div>
              </fieldset>
            );
          })}
          {rules.length < MAX_SMART_RULES && (
            <Button type="button" variant="outline" size="sm" onClick={addRule}>
              <Plus className="mr-1 h-4 w-4" /> {tr('Add a rule')}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            {tr('When no rule fits, the visitor goes where the link would go without the smart link.')}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving ? tr('Saving…') : tr('Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
