'use client';

/**
 * Compliance profiles (ONB-6, BEY-19): which countries each covers, whether it refuses
 * applications, and the agreements and documents it asks for. Partners from countries no profile
 * lists use the default one. Saving re-checks every partner.
 */
import {
  countryName,
  ITEM_TYPE_LABEL,
  ITEM_TYPES,
  type ItemType,
  TAX_FORM_LABEL,
  TAX_FORM_SETTINGS,
  type TaxFormSetting,
} from '@fb/shared/compliance';
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { errorOf } from '@/components/compliance-types';
import { CountryMultiSelect } from '@/components/country-select';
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
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Requirement {
  id?: string;
  type: ItemType;
  agreementId: string | null;
  label: string;
  instructions: string | null;
  appliesTo: 'INDIVIDUAL' | 'COMPANY' | null;
  required: boolean;
  holdsPayments: boolean;
  taxForm: TaxFormSetting | null;
  validDays: number | null;
}
interface Profile {
  id: string;
  name: string;
  description: string | null;
  countries: string[];
  isDefault: boolean;
  blockSignups: boolean;
  requirements: Requirement[];
  partners: number;
}
type Draft = Omit<Profile, 'id' | 'partners'> & { id: string | null };

const selectClass =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

const APPLIES: Record<string, string> = {
  '': 'Everyone',
  INDIVIDUAL: 'Individuals only',
  COMPANY: 'Companies only',
};

function itemSummary(r: Requirement, agreements: { id: string; title: string }[]) {
  const what =
    r.type === 'AGREEMENT'
      ? (agreements.find((a) => a.id === r.agreementId)?.title ?? 'Agreement')
      : r.type === 'TAX_FORM'
        ? `${r.label} (${TAX_FORM_LABEL[r.taxForm ?? 'AUTO']})`
        : r.label;
  const bits = [r.required ? null : 'optional', r.appliesTo ? APPLIES[r.appliesTo].toLowerCase() : null];
  if (r.required && r.holdsPayments) bits.push('holds payments');
  if (r.validDays) bits.push(`valid ${r.validDays} days`);
  return { what, more: bits.filter(Boolean).join(' · ') };
}

const blankItem = (type: ItemType): Requirement => ({
  type,
  agreementId: null,
  label: type === 'AGREEMENT' ? '' : ITEM_TYPE_LABEL[type],
  instructions: null,
  appliesTo: type === 'COMPANY_DOCUMENT' ? 'COMPANY' : null,
  required: true,
  holdsPayments: true,
  taxForm: type === 'TAX_FORM' ? 'AUTO' : null,
  validDays: null,
});

export function ComplianceProfiles() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('compliance.manage');
  const [data, setData] = useState<{
    profiles: Profile[];
    agreements: { id: string; title: string }[];
  } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/compliance/profiles');
    if (!res.ok) return toast.error(await errorOf(res, 'Could not load the profiles'));
    setData(await res.json());
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const open = (p: Profile | null) => {
    setError('');
    setDraft(
      p
        ? { ...p, requirements: p.requirements.map((r) => ({ ...r })) }
        : {
            id: null,
            name: '',
            description: null,
            countries: [],
            isDefault: false,
            blockSignups: false,
            requirements: [],
          },
    );
  };

  const setItem = (i: number, patch: Partial<Requirement>) =>
    setDraft(
      (d) => d && { ...d, requirements: d.requirements.map((r, j) => (j === i ? { ...r, ...patch } : r)) },
    );
  const move = (i: number, by: number) =>
    setDraft((d) => {
      if (!d) return d;
      const list = [...d.requirements];
      const [r] = list.splice(i, 1);
      list.splice(i + by, 0, r);
      return { ...d, requirements: list };
    });

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError('');
    const { id, ...body } = draft;
    const res = await fetch(id ? `/api/admin/compliance/profiles/${id}` : '/api/admin/compliance/profiles', {
      method: id ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!res.ok) return setError(await errorOf(res));
    toast.success('Saved. Every partner was checked again.');
    setDraft(null);
    load();
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    const res = await fetch(`/api/admin/compliance/profiles/${deleting.id}`, { method: 'DELETE' });
    setBusy(false);
    if (!res.ok) return toast.error(await errorOf(res));
    toast.success('Profile deleted. Its partners now use the profile for their country or the default.');
    setDeleting(null);
    load();
  }

  if (!data) return <Skeleton className="h-48 w-full" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          A partner uses the profile listing their country, or the default. Staff can also pick one per
          partner.
        </p>
        {canManage && (
          <Button size="sm" onClick={() => open(null)}>
            <Plus className="mr-2 h-4 w-4" />
            New profile
          </Button>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {data.profiles.map((p) => (
          <Card key={p.id} data-testid="profile">
            <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
              <div className="min-w-0">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {p.name}
                  {p.isDefault && <Badge variant="secondary">Default</Badge>}
                  {p.blockSignups && <Badge variant="destructive">Refuses applications</Badge>}
                </CardTitle>
                <CardDescription className="[overflow-wrap:anywhere]">
                  {p.isDefault
                    ? 'Every country no other profile lists'
                    : p.countries.map((c) => countryName(c)).join(', ') || 'No countries yet'}
                  {' · '}
                  {p.partners === 1 ? '1 partner' : `${p.partners} partners`}
                </CardDescription>
              </div>
              {canManage && (
                <div className="flex shrink-0 gap-1">
                  <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => open(p)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  {!p.isDefault && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete ${p.name}`}
                      onClick={() => setDeleting(p)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent>
              {p.description && <p className="mb-2 text-sm text-muted-foreground">{p.description}</p>}
              {p.requirements.length === 0 ? (
                <p className="text-sm text-muted-foreground">Asks for nothing.</p>
              ) : (
                <ol className="list-decimal space-y-1 pl-5 text-sm">
                  {p.requirements.map((r) => {
                    const s = itemSummary(r, data.agreements);
                    return (
                      <li key={r.id}>
                        {s.what}
                        {s.more && <span className="text-muted-foreground"> · {s.more}</span>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {draft && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {draft.id ? `Edit ${draft.name || 'profile'}` : 'New compliance profile'}
                </DialogTitle>
                <DialogDescription>
                  Saving checks every partner again; items that hold payments hold them from the next payout.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="p-name">Name</Label>
                    <Input
                      id="p-name"
                      maxLength={80}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="p-desc">Description (staff only)</Label>
                    <Input
                      id="p-desc"
                      maxLength={500}
                      value={draft.description ?? ''}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="p-default"
                      checked={draft.isDefault}
                      onCheckedChange={(v) => setDraft({ ...draft, isDefault: v === true })}
                    />
                    <Label htmlFor="p-default">Default profile (every other country)</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="p-block"
                      checked={draft.blockSignups}
                      onCheckedChange={(v) => setDraft({ ...draft, blockSignups: v === true })}
                    />
                    <Label htmlFor="p-block">Refuse applications from these countries</Label>
                  </div>
                </div>
                {!draft.isDefault && (
                  <div className="space-y-2">
                    <Label htmlFor="p-country">Countries</Label>
                    <CountryMultiSelect
                      id="p-country"
                      value={draft.countries}
                      onChange={(countries) => setDraft({ ...draft, countries })}
                    />
                  </div>
                )}
                {!draft.blockSignups && (
                  <div className="space-y-2">
                    <div className="text-sm font-medium">What partners must do</div>
                    {draft.requirements.map((r, i) => (
                      <fieldset
                        key={r.id ?? `new-${i}`}
                        className="space-y-2 rounded-md border p-3"
                        data-testid="profile-item"
                      >
                        <legend className="px-1 text-xs font-medium text-muted-foreground">
                          {i + 1}. {ITEM_TYPE_LABEL[r.type]}
                        </legend>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {r.type === 'AGREEMENT' ? (
                            <div className="space-y-1">
                              <Label htmlFor={`i-agr-${i}`}>Agreement</Label>
                              <select
                                id={`i-agr-${i}`}
                                className={selectClass}
                                value={r.agreementId ?? ''}
                                onChange={(e) => {
                                  const a = data.agreements.find((x) => x.id === e.target.value);
                                  setItem(i, {
                                    agreementId: e.target.value || null,
                                    label: a?.title ?? r.label,
                                  });
                                }}
                              >
                                <option value="">Choose…</option>
                                {data.agreements.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.title}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <Label htmlFor={`i-label-${i}`}>Name partners see</Label>
                              <Input
                                id={`i-label-${i}`}
                                maxLength={120}
                                value={r.label}
                                onChange={(e) => setItem(i, { label: e.target.value })}
                              />
                            </div>
                          )}
                          {r.type === 'TAX_FORM' && (
                            <div className="space-y-1">
                              <Label htmlFor={`i-tax-${i}`}>Form</Label>
                              <select
                                id={`i-tax-${i}`}
                                className={selectClass}
                                aria-describedby={`i-tax-${i}-hint`}
                                value={r.taxForm ?? 'AUTO'}
                                onChange={(e) => setItem(i, { taxForm: e.target.value as TaxFormSetting })}
                              >
                                {TAX_FORM_SETTINGS.map((t) => (
                                  <option key={t} value={t}>
                                    {TAX_FORM_LABEL[t]}
                                  </option>
                                ))}
                              </select>
                              <p id={`i-tax-${i}-hint`} className="text-xs text-muted-foreground">
                                {(r.taxForm ?? 'AUTO') === 'AUTO'
                                  ? 'W-9 for US partners; W-8BEN for other individuals, W-8BEN-E for other companies.'
                                  : 'Every partner of this profile sends this form.'}
                              </p>
                            </div>
                          )}
                          <div className="space-y-1">
                            <Label htmlFor={`i-who-${i}`}>Asked of</Label>
                            <select
                              id={`i-who-${i}`}
                              className={selectClass}
                              value={r.appliesTo ?? ''}
                              onChange={(e) =>
                                setItem(i, {
                                  appliesTo: (e.target.value || null) as Requirement['appliesTo'],
                                })
                              }
                            >
                              {Object.entries(APPLIES).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </div>
                          {r.type !== 'AGREEMENT' && r.type !== 'TAX_FORM' && r.type !== 'IDENTITY_CHECK' && (
                            <div className="space-y-1">
                              <Label htmlFor={`i-days-${i}`}>Valid for (days, optional)</Label>
                              <Input
                                id={`i-days-${i}`}
                                type="number"
                                min={1}
                                max={3650}
                                value={r.validDays ?? ''}
                                onChange={(e) =>
                                  setItem(i, { validDays: e.target.value ? Number(e.target.value) : null })
                                }
                              />
                            </div>
                          )}
                        </div>
                        {r.type === 'IDENTITY_CHECK' && (
                          <p className="text-xs text-muted-foreground">
                            Partners show their ID on the identity check provider&apos;s page (set it up under
                            Identity checks). An approved check also sets their verified name.
                          </p>
                        )}
                        {r.type !== 'AGREEMENT' && (
                          <div className="space-y-1">
                            <Label htmlFor={`i-help-${i}`}>Instructions for partners (optional)</Label>
                            <Textarea
                              id={`i-help-${i}`}
                              rows={2}
                              maxLength={1000}
                              value={r.instructions ?? ''}
                              onChange={(e) => setItem(i, { instructions: e.target.value })}
                            />
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-x-4 gap-y-2">
                            <div className="flex items-center gap-2">
                              <Checkbox
                                id={`i-req-${i}`}
                                checked={r.required}
                                onCheckedChange={(v) => setItem(i, { required: v === true })}
                              />
                              <Label htmlFor={`i-req-${i}`} className="font-normal">
                                Required
                              </Label>
                            </div>
                            {r.required && (
                              <div className="flex items-center gap-2">
                                <Checkbox
                                  id={`i-hold-${i}`}
                                  checked={r.holdsPayments}
                                  onCheckedChange={(v) => setItem(i, { holdsPayments: v === true })}
                                />
                                <Label htmlFor={`i-hold-${i}`} className="font-normal">
                                  Hold payments until done
                                </Label>
                              </div>
                            )}
                          </div>
                          <div className="flex gap-1">
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label="Move up"
                              disabled={i === 0}
                              onClick={() => move(i, -1)}
                            >
                              <ArrowUp className="h-4 w-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label="Move down"
                              disabled={i === draft.requirements.length - 1}
                              onClick={() => move(i, 1)}
                            >
                              <ArrowDown className="h-4 w-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label="Remove item"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  requirements: draft.requirements.filter((_, j) => j !== i),
                                })
                              }
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      </fieldset>
                    ))}
                    <div className="flex flex-wrap gap-2">
                      {ITEM_TYPES.map((t) => (
                        <Button
                          key={t}
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setDraft({ ...draft, requirements: [...draft.requirements, blankItem(t)] })
                          }
                        >
                          <Plus className="mr-1 h-3 w-3" />
                          {ITEM_TYPE_LABEL[t]}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
                {error && (
                  <p className="text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button onClick={save} disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.name}?</DialogTitle>
            <DialogDescription>
              Its partners move to the profile for their country or the default. Documents they sent are kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={remove}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
