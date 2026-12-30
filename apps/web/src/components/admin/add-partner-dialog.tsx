'use client';

/**
 * Staff add a person as a partner, or as a sub-affiliate under a master, in one step. Name and
 * email are needed (and the master, for a sub); the rest is optional: phone with its country code
 * (it starts with the programme's code, set on the Partners page), country (taken from the phone
 * code until staff choose one), company, Telegram, group, manager, tags, the language of the
 * invitation, and a commission plan of their own from a day staff choose (with plans.manage;
 * without one the programme's usual plan applies). Email, phone and company are checked against
 * other partners as they are typed: a warning, except that an email already in use cannot be
 * added again. The account is active straight away and the person gets an email to choose their
 * own password (the link works as long as the Partners page says); a master gets a notice in their
 * portal. Opened from the Partners page, and as "Add a sub" from a partner's Sub-affiliates tab.
 */
import { phoneFromParts } from '@fb/shared/countries';
import { normaliseTags } from '@fb/shared/partners';
import { Check, ChevronsUpDown, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PartnerPicker, type PickedPartner, partnerLabel } from '@/components/admin/partner-picker';
import { CountrySelect } from '@/components/country-select';
import { PhoneField, PhoneHint } from '@/components/phone-field';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

/** "None" in a list (a Select item cannot have an empty value) */
const NONE = '__none';

interface Options {
  managers: { id: string; name: string }[];
  groups: { id: string; name: string }[];
  tags: string[];
  languages: { code: string; label: string }[];
  phoneCountry: string;
  inviteHours: number;
}

interface Plan {
  id: string;
  name: string;
  description: string | null;
}

interface Duplicate {
  field: 'email' | 'phone' | 'company';
  partner: { id: string; name: string; referralCode: string } | null;
}

interface Added {
  id: string;
  email: string;
  master: PickedPartner | null;
  details: string[];
  warning?: string;
}

const today = () => new Date().toISOString().slice(0, 10);
const hoursText = (h: number) =>
  h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`;

export function AddPartnerDialog({
  mode,
  open,
  onOpenChange,
  master: presetMaster = null,
  canAssignPlan = false,
  onAdded,
}: {
  /** A partner on their own, or a sub-affiliate under a master */
  mode: 'partner' | 'sub';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The master to start with (a partner's own Sub-affiliates tab) */
  master?: PickedPartner | null;
  /** The staff member may assign plans (plans.manage): shows the plan fields */
  canAssignPlan?: boolean;
  onAdded?: () => void;
}) {
  const sub = mode === 'sub';
  const f = sub ? 'ns' : 'np';
  const [options, setOptions] = useState<Options | null>(null);
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneCountry, setPhoneCountry] = useState<string | null>(null);
  const [phoneNumber, setPhoneNumber] = useState('');
  // The country follows the phone code until staff choose one themselves
  const [chosenCountry, setChosenCountry] = useState<{ code: string | null } | null>(null);
  const [company, setCompany] = useState('');
  const [telegram, setTelegram] = useState('');
  const [groupId, setGroupId] = useState(NONE);
  const [managerId, setManagerId] = useState(NONE);
  const [tags, setTags] = useState('');
  const [locale, setLocale] = useState('en');
  const [planId, setPlanId] = useState<string | null>(null);
  const [planFrom, setPlanFrom] = useState(today);
  const [master, setMaster] = useState<PickedPartner | null>(presetMaster);
  const [duplicates, setDuplicates] = useState<{ matches: Duplicate[]; emailTaken: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
  // The preset as it is when the dialog opens (a new object on every render of the parent is fine)
  const preset = useRef(presetMaster);
  preset.current = presetMaster;

  function clearPerson() {
    setName('');
    setEmail('');
    setPhoneNumber('');
    setChosenCountry(null);
    setCompany('');
    setTelegram('');
    setTags('');
    setDuplicates(null);
    setAdded(null);
  }

  // A fresh form each time it opens
  useEffect(() => {
    if (!open) return;
    clearPerson();
    setGroupId(NONE);
    setManagerId(NONE);
    setLocale('en');
    setPlanId(null);
    setPlanFrom(today());
    setMaster(preset.current);
  }, [open]);

  // What the lists offer, and the programme's phone code, once
  useEffect(() => {
    if (!open || options) return;
    fetch('/api/admin/affiliates/add-options')
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(`The form could not be loaded (${r.status})`)),
      )
      .then((b: Options) => {
        setOptions(b);
        setPhoneCountry((c) => c ?? b.phoneCountry);
      })
      .catch((e) => toast.error((e as Error).message));
  }, [open, options]);

  // Active plans, once, when the plan field is shown
  useEffect(() => {
    if (!open || !canAssignPlan || plans) return;
    fetch('/api/admin/plans')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Plans could not be loaded (${r.status})`))))
      .then((b: { plans?: (Plan & { status: string })[] }) =>
        setPlans(
          (b.plans ?? [])
            .filter((p) => p.status === 'ACTIVE')
            .map(({ id, name, description }) => ({ id, name, description })),
        ),
      )
      .catch((e) => {
        setPlans([]);
        toast.error((e as Error).message);
      });
  }, [open, canAssignPlan, plans]);

  const phoneTyped = !!phoneNumber.trim();
  const phone = phoneTyped ? phoneFromParts(phoneCountry, phoneNumber) : null;
  const phoneBad = phoneTyped && !phone;
  const country = chosenCountry ? chosenCountry.code : phone ? phoneCountry : null;
  const chosenPlan = planId ? (plans?.find((p) => p.id === planId) ?? null) : null;
  const tagList = useMemo(() => normaliseTags(tags.split(',').filter((t) => t.trim())), [tags]);

  // Other partners with this email, phone or company, a moment after typing stops
  useEffect(() => {
    if (!open || added) return;
    const q = new URLSearchParams();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) q.set('email', email.trim());
    if (phone) q.set('phone', phone);
    if (company.trim().length >= 2) q.set('company', company.trim());
    if (!q.size) {
      setDuplicates(null);
      return;
    }
    const t = setTimeout(() => {
      fetch(`/api/admin/affiliates/duplicates?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => setDuplicates(b))
        .catch(() => setDuplicates(null));
    }, 400);
    return () => clearTimeout(t);
  }, [open, added, email, phone, company]);
  const dupes = (field: Duplicate['field']) => duplicates?.matches.filter((m) => m.field === field) ?? [];
  const emailInUse = dupes('email').length > 0 || duplicates?.emailTaken === true;

  async function save() {
    if (sub && !master) return;
    setBusy(true);
    try {
      const res = await fetch('/api/admin/affiliates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          email,
          ...(phone && { phone }),
          ...(country && { country }),
          ...(company.trim() && { companyName: company.trim() }),
          ...(telegram.trim() && { telegram: telegram.trim() }),
          ...(groupId !== NONE && { groupId }),
          ...(managerId !== NONE && { managerId }),
          ...(tagList.tags.length && { tags: tagList.tags }),
          ...(locale !== 'en' && { locale }),
          ...(chosenPlan && { planId: chosenPlan.id, planFrom }),
          ...(sub && master && { masterId: master.id }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(body.details?.[0]?.message ?? body.error ?? `Request failed (${res.status})`);
      const a = body.affiliate;
      const from = a.plan?.from ? String(a.plan.from).slice(0, 10) : null;
      setAdded({
        id: a.id,
        email: a.email,
        master: sub ? master : null,
        details: [
          a.plan && `Plan: ${a.plan.name} (${from && from > today() ? `from ${from}` : 'from now'})`,
          a.phone && `Phone: ${a.phone}`,
          a.country && `Country: ${a.country}`,
          a.companyName && `Company: ${a.companyName}`,
          a.telegram && `Telegram: ${a.telegram}`,
          a.group && `Group: ${a.group.name}`,
          a.manager && `Manager: ${a.manager.name}`,
          a.tags?.length && `Tags: ${a.tags.join(', ')}`,
          a.locale && a.locale !== 'en' && `Invitation in ${languageName(options, a.locale)}`,
        ].filter((x): x is string => typeof x === 'string'),
        warning: body.warning,
      });
      onAdded?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ready =
    !!name.trim() &&
    !!email.trim() &&
    !phoneBad &&
    !emailInUse &&
    tagList.invalid.length === 0 &&
    (!sub || !!master) &&
    (!chosenPlan || planFrom >= today());
  const submit = sub ? 'Add sub-affiliate' : 'Add partner';
  const field = 'grid min-w-0 grid-cols-1 content-start gap-2';
  const optional = <span className="font-normal text-muted-foreground">(optional)</span>;
  const unusedTags = (options?.tags ?? []).filter((t) => !tagList.tags.includes(t)).slice(0, 8);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{sub ? 'Add a sub-affiliate' : 'Add a partner'}</DialogTitle>
          <DialogDescription>
            {sub
              ? 'They join under the master you choose, active straight away, and get an email to choose their own password. The master is told in their portal.'
              : 'The partner is active straight away and gets an email to choose their own password.'}
          </DialogDescription>
        </DialogHeader>
        {added ? (
          <div className="space-y-2 text-sm" role="status">
            <p className="[overflow-wrap:anywhere]">
              {added.master ? (
                <>
                  Sub-affiliate added under <strong>{partnerLabel(added.master)}</strong>.
                </>
              ) : (
                'Partner added.'
              )}{' '}
              An invitation to choose a password was sent to <strong>{added.email}</strong>.
            </p>
            {added.details.length > 0 && (
              <p className="text-muted-foreground [overflow-wrap:anywhere]">{added.details.join('. ')}.</p>
            )}
            {added.warning ? (
              <p className="text-destructive">
                {added.warning}. You can send it again from the partner’s page or the Invited tab.
              </p>
            ) : (
              <p className="text-muted-foreground">
                The link works for {hoursText(options?.inviteHours ?? 72)}. Until they choose a password, they
                are on the Invited tab, where you can send it again.
              </p>
            )}
            <p>
              <Link
                className="underline underline-offset-2"
                href={`/admin/partners/${encodeURIComponent(added.id)}`}
              >
                Open the new partner
              </Link>
            </p>
          </div>
        ) : (
          <form
            id={`${f}-form`}
            className="grid grid-cols-1 gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready && !busy) void save();
            }}
          >
            <div className={field}>
              <Label htmlFor={`${f}-name`}>Name</Label>
              <Input
                id={`${f}-name`}
                value={name}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className={field}>
              <Label htmlFor={`${f}-email`}>Email</Label>
              <Input
                id={`${f}-email`}
                type="email"
                value={email}
                maxLength={254}
                aria-invalid={emailInUse || undefined}
                aria-describedby={`${f}-email-dupes`}
                onChange={(e) => setEmail(e.target.value)}
              />
              <DuplicateNote
                id={`${f}-email-dupes`}
                matches={dupes('email')}
                blocking
                other={duplicates?.emailTaken ? 'This email signs in as staff or an advertiser.' : null}
              />
            </div>

            <div className={cn(field, 'sm:col-span-2')}>
              <Label htmlFor={`${f}-phone`}>Phone {optional}</Label>
              <PhoneField
                id={`${f}-phone`}
                country={phoneCountry}
                onCountryChange={setPhoneCountry}
                number={phoneNumber}
                onNumberChange={setPhoneNumber}
                invalid={phoneBad}
                aria-describedby={`${f}-phone-hint ${f}-phone-dupes`}
              />
              <PhoneHint id={`${f}-phone-hint`} country={phoneCountry} number={phoneNumber} />
              <DuplicateNote id={`${f}-phone-dupes`} matches={dupes('phone')} />
            </div>

            <div className={field}>
              <Label htmlFor={`${f}-country`}>Country of residence {optional}</Label>
              <CountrySelect
                id={`${f}-country`}
                value={country}
                clearLabel="Not set"
                placeholder="Not set"
                onChange={(c) => setChosenCountry({ code: c })}
                aria-describedby={`${f}-country-hint`}
              />
              <p id={`${f}-country-hint`} className="text-xs text-muted-foreground">
                {chosenCountry
                  ? 'Picks their compliance profile and country plans.'
                  : 'Taken from the phone code; change it if they live elsewhere.'}
              </p>
            </div>
            {options && options.languages.length > 1 && (
              <div className={field}>
                <Label htmlFor={`${f}-locale`}>Language</Label>
                <Select value={locale} onValueChange={setLocale}>
                  <SelectTrigger
                    id={`${f}-locale`}
                    className="w-full min-w-0"
                    aria-describedby={`${f}-locale-hint`}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {options.languages.map((l) => (
                      <SelectItem key={l.code} value={l.code}>
                        {l.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p id={`${f}-locale-hint`} className="text-xs text-muted-foreground">
                  Of the invitation email and their portal; they can change it later.
                </p>
              </div>
            )}

            {sub && (
              <div className={cn(field, 'sm:col-span-2')}>
                <Label htmlFor={`${f}-master`}>Master</Label>
                <PartnerPicker
                  id={`${f}-master`}
                  value={master}
                  onChange={setMaster}
                  placeholder="Select master"
                />
                <p className="text-xs text-muted-foreground">
                  The partner they join under. The master earns overrides on their sales from now on. Adding
                  many?{' '}
                  <Link className="underline underline-offset-2" href="/admin/data?tab=imports&kind=PARTNERS">
                    Import a CSV file
                  </Link>{' '}
                  with a master column.
                </p>
              </div>
            )}

            <div className={field}>
              <Label htmlFor={`${f}-company`}>Company {optional}</Label>
              <Input
                id={`${f}-company`}
                value={company}
                maxLength={200}
                aria-describedby={`${f}-company-dupes`}
                onChange={(e) => setCompany(e.target.value)}
              />
              <DuplicateNote id={`${f}-company-dupes`} matches={dupes('company')} />
            </div>
            <div className={field}>
              <Label htmlFor={`${f}-telegram`}>Telegram {optional}</Label>
              <Input
                id={`${f}-telegram`}
                value={telegram}
                maxLength={64}
                placeholder="@name"
                onChange={(e) => setTelegram(e.target.value)}
              />
            </div>
            <div className={field}>
              <Label htmlFor={`${f}-group`}>Group {optional}</Label>
              <Select value={groupId} onValueChange={setGroupId} disabled={!options}>
                <SelectTrigger id={`${f}-group`} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No group</SelectItem>
                  {options?.groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={field}>
              <Label htmlFor={`${f}-manager`}>Manager {optional}</Label>
              <Select value={managerId} onValueChange={setManagerId} disabled={!options}>
                <SelectTrigger id={`${f}-manager`} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No manager</SelectItem>
                  {options?.managers.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={cn(field, 'sm:col-span-2')}>
              <Label htmlFor={`${f}-tags`}>Tags {optional}</Label>
              <Input
                id={`${f}-tags`}
                value={tags}
                maxLength={500}
                placeholder="vip, latam"
                aria-invalid={tagList.invalid.length > 0 || undefined}
                aria-describedby={`${f}-tags-hint`}
                onChange={(e) => setTags(e.target.value)}
              />
              <div
                id={`${f}-tags-hint`}
                className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
              >
                {tagList.invalid.length ? (
                  <span className="text-destructive">
                    Not a valid tag: {tagList.invalid[0]} (letters, digits, - and _).
                  </span>
                ) : (
                  <span>Separate tags with commas.</span>
                )}
                {unusedTags.length > 0 && <span>In use:</span>}
                {unusedTags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="rounded-full border px-2 py-0.5 hover:bg-muted"
                    aria-label={`Add the tag ${t}`}
                    onClick={() => setTags([...tagList.tags, t].join(', '))}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {canAssignPlan && (
              <>
                <div className={field}>
                  <Label htmlFor={`${f}-plan`}>Commission plan {optional}</Label>
                  <PlanPicker id={`${f}-plan`} plans={plans} value={planId} onChange={setPlanId} />
                </div>
                <div className={field}>
                  <Label htmlFor={`${f}-plan-from`}>Plan starts</Label>
                  <Input
                    id={`${f}-plan-from`}
                    type="date"
                    value={planFrom}
                    min={today()}
                    disabled={!chosenPlan}
                    aria-invalid={(chosenPlan && planFrom < today()) || undefined}
                    onChange={(e) => setPlanFrom(e.target.value)}
                  />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  A plan of their own, from today (straight away) or a later day. Without one, the plan for
                  their group, country or the whole programme applies. It can be changed later on Plans &amp;
                  campaigns.
                </p>
              </>
            )}
          </form>
        )}
        <DialogFooter>
          {added ? (
            <>
              <Button variant="outline" onClick={clearPerson}>
                Add another
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form={`${f}-form`} disabled={busy || !ready}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {submit}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const languageName = (o: Options | null, code: string) =>
  o?.languages.find((l) => l.code === code)?.label ?? code;

/** Other partners with the same email, phone or company: a link to each the staff member may see */
function DuplicateNote({
  id,
  matches,
  blocking = false,
  other = null,
}: {
  id: string;
  matches: Duplicate[];
  /** The value cannot be used again (an email) */
  blocking?: boolean;
  other?: string | null;
}) {
  if (!matches.length && !other) return <span id={id} className="hidden" />;
  return (
    <p
      id={id}
      className={cn('text-xs [overflow-wrap:anywhere]', blocking ? 'text-destructive' : 'text-amber-700')}
      role="status"
    >
      {other ?? (
        <>
          {blocking ? 'Already a partner: ' : 'Also on '}
          {matches.map((m, i) => (
            <span key={m.partner?.id ?? i}>
              {i > 0 && ', '}
              {m.partner ? (
                <Link
                  className="underline underline-offset-2"
                  href={`/admin/partners/${encodeURIComponent(m.partner.id)}`}
                  target="_blank"
                >
                  {m.partner.name} ({m.partner.referralCode})
                </Link>
              ) : (
                'a partner you cannot see'
              )}
            </span>
          ))}
          {blocking ? '.' : '. Check it is not the same person.'}
        </>
      )}
    </p>
  );
}

/** A searchable list of the active plans, with the programme's usual plan first */
function PlanPicker({
  id,
  plans,
  value,
  onChange,
}: {
  id: string;
  plans: Plan[] | null;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);
  const q = search.trim().toLowerCase();
  const shown = (plans ?? []).filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q),
  );
  const chosen = value ? plans?.find((p) => p.id === value) : null;
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          disabled={!plans}
          className="h-9 w-full min-w-0 justify-between px-3 font-normal shadow-none"
        >
          <span className="truncate">
            {!plans ? 'Loading plans…' : (chosen?.name ?? 'The programme’s usual plan')}
          </span>
          <ChevronsUpDown className="ml-1 size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-72 max-w-[calc(100vw-2rem)] p-0"
        align="start"
      >
        <Command shouldFilter={false} loop label="Search plans">
          <CommandInput value={search} onValueChange={setSearch} placeholder="Search plans" />
          <CommandList className="max-h-72">
            <CommandEmpty>No plan matches “{search}”.</CommandEmpty>
            <CommandGroup>
              {!q && (
                <CommandItem
                  value={NONE}
                  onSelect={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                >
                  <Check className={cn(value ? 'opacity-0' : 'opacity-100')} aria-hidden />
                  The programme’s usual plan
                </CommandItem>
              )}
              {shown.map((p) => (
                <CommandItem
                  key={p.id}
                  value={p.id}
                  onSelect={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                >
                  <Check className={cn(p.id === value ? 'opacity-100' : 'opacity-0')} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    {p.description && (
                      <span className="block truncate text-xs text-muted-foreground">{p.description}</span>
                    )}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
