'use client';

/**
 * The share of their subs' commission a partner takes (MT-4, see lib/master-splits), when the
 * programme lets partners choose: one share for all subs, groups of their own with a share each,
 * and a share for one sub; a sub's own share wins over their group's, which wins over the one for
 * all, and none goes above the highest share Funded Beyond allows. Several subs can be changed at
 * once. Splits Funded Beyond set by hand are shown but cannot be changed here.
 */
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { type PageTranslate, useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type From = 'OWN' | 'GROUP' | 'ALL' | 'NONE' | 'STAFF';
interface Group {
  id: string;
  name: string;
  percent: string;
  members: number;
}
interface Sub {
  id: string;
  referralCode: string;
  name: string;
  status: string;
  groupId: string | null;
  own: string | null;
  current: string | null;
  from: From;
  capped: boolean;
}
interface View {
  enabled: boolean;
  max: string;
  all: string | null;
  groups: Group[];
  subs: Sub[];
}

const NO_GROUP = '__none';
const SHARE = /^\d{1,3}(\.\d{1,2})?$/;

async function send(tr: PageTranslate, body: unknown): Promise<View & { changed: number }> {
  const res = await fetch('/api/affiliate/sub-splits', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error ?? tr('Request failed ({status})', { status: res.status }));
  return r;
}

function sourceText(tr: PageTranslate, s: Sub, groups: Map<string, Group>): string {
  switch (s.from) {
    case 'OWN':
      return tr('their own share');
    case 'GROUP':
      return tr('group {name}', { name: (s.groupId && groups.get(s.groupId)?.name) || '' });
    case 'ALL':
      return tr('your share for all subs');
    case 'STAFF':
      return tr('set by Funded Beyond');
    default:
      return tr('no share chosen');
  }
}

export function SubSplits({ onChanged }: { onChanged: () => void }) {
  const tr = useT();
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState('');
  const [editing, setEditing] = useState<{ id?: string; name: string; percent: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [bulkGroup, setBulkGroup] = useState('');
  const [bulkShare, setBulkShare] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const take = useCallback((v: View) => {
    setView(v);
    setAll(v.all ?? '');
    setDrafts({});
  }, []);
  const load = useCallback(async () => {
    const res = await fetch('/api/affiliate/sub-splits');
    if (res.ok) take(await res.json());
  }, [take]);
  useEffect(() => {
    load();
  }, [load]);

  const groups = useMemo(() => new Map((view?.groups ?? []).map((g) => [g.id, g])), [view]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (view?.subs ?? []).filter(
      (s) => !q || s.name.toLowerCase().includes(q) || s.referralCode.toLowerCase().includes(q),
    );
  }, [view, query]);
  const choosable = shown.filter((s) => s.from !== 'STAFF');

  if (!view?.enabled) return null;

  async function run(body: unknown, done: (changed: number) => string) {
    setBusy(true);
    try {
      const r = await send(tr, body);
      take(r);
      toast.success(done(r.changed));
      if (r.changed) onChanged();
      return true;
    } catch (e) {
      toast.error(tr((e as Error).message));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const changedText = (n: number) =>
    tr(
      '{n, plural, =0 {no sub’s share changed} one {# sub’s share changed} other {# subs’ shares changed}}',
      {
        n,
      },
    );
  const valid = (v: string) => SHARE.test(v.trim()) && Number(v) <= Number(view.max);

  const saveAll = (value: string | null) =>
    run({ action: 'all', percent: value }, (n) =>
      value == null
        ? tr('No share for all subs: {changed}', { changed: changedText(n) })
        : tr('{percent}% for all subs: {changed}', { percent: value, changed: changedText(n) }),
    );
  const saveGroup = async () => {
    if (!editing) return;
    const ok = await run(
      {
        action: 'group',
        ...(editing.id && { id: editing.id }),
        name: editing.name.trim(),
        percent: editing.percent.trim(),
      },
      (n) => tr('Group {name} saved: {changed}', { name: editing.name.trim(), changed: changedText(n) }),
    );
    if (ok) setEditing(null);
  };
  const deleteGroup = (g: Group) =>
    run({ action: 'deleteGroup', id: g.id }, (n) =>
      tr('Group {name} removed: {changed}', { name: g.name, changed: changedText(n) }),
    );
  const setSubs = async (ids: string[], change: { own?: string | null; groupId?: string | null }) => {
    const ok = await run({ action: 'subs', ids, ...change }, (n) =>
      tr('{count, plural, one {# sub updated} other {# subs updated}}: {changed}', {
        count: ids.length,
        changed: changedText(n),
      }),
    );
    if (ok && ids.length > 1) setSelected(new Set());
    return ok;
  };
  const saveOwn = (s: Sub) => {
    const d = (drafts[s.id] ?? s.own ?? '').trim();
    if (d === (s.own ?? '')) return;
    if (d && !valid(d)) {
      toast.error(tr('Enter a share from 0 to {max}%', { max: view.max }));
      return;
    }
    setSubs([s.id], { own: d || null });
  };
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  const allChecked = choosable.length > 0 && choosable.every((s) => selected.has(s.id));

  return (
    <Card data-testid="sub-splits">
      <CardHeader>
        <CardTitle className="text-base">{tr('Your share of your subs’ commission')}</CardTitle>
        <CardDescription>
          {tr(
            'Choose how much of each sub’s commission comes to you, up to {max}%. Funded Beyond pays the same in total: your share comes out of the sub’s commission. Changes count from now on, and the sub is told.',
            { max: view.max },
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        {/* For all subs */}
        <section className="space-y-2" aria-labelledby="split-all-h">
          <h3 id="split-all-h" className="font-medium">
            {tr('For all your subs')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {tr('Used for every sub without a group or a share of their own, new subs included.')}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <Input
                aria-label={tr('Share for all subs (%)')}
                className="w-24 text-right"
                inputMode="decimal"
                placeholder="0"
                value={all}
                onChange={(e) => setAll(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && valid(all) && saveAll(all.trim())}
              />
              <span className="text-muted-foreground">%</span>
            </div>
            <Button
              size="sm"
              disabled={busy || !valid(all) || all.trim() === (view.all ?? '')}
              onClick={() => saveAll(all.trim())}
            >
              {tr('Save')}
            </Button>
            {view.all != null && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => saveAll(null)}>
                {tr('No share for all')}
              </Button>
            )}
          </div>
        </section>

        {/* Groups */}
        <section className="space-y-2" aria-labelledby="split-groups-h">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="split-groups-h" className="font-medium">
              {tr('Groups')}
            </h3>
            {!editing && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditing({ name: '', percent: view.all ?? '' })}
              >
                <Plus className="mr-1 h-4 w-4" /> {tr('New group')}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {tr(
              'Give a group one share, then put subs in it below. A group’s share wins over the one for all.',
            )}
          </p>
          {editing && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border p-3" data-testid="group-form">
              <div className="min-w-0 flex-[1_1_10rem] space-y-1">
                <Label htmlFor="group-name" className="text-xs">
                  {tr('Group name')}
                </Label>
                <Input
                  id="group-name"
                  maxLength={60}
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="group-share" className="text-xs">
                  {tr('Share (%)')}
                </Label>
                <Input
                  id="group-share"
                  className="w-24 text-right"
                  inputMode="decimal"
                  value={editing.percent}
                  onChange={(e) => setEditing({ ...editing, percent: e.target.value })}
                />
              </div>
              <Button
                size="sm"
                disabled={busy || !editing.name.trim() || !valid(editing.percent)}
                onClick={saveGroup}
              >
                {tr('Save group')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                {tr('Cancel')}
              </Button>
            </div>
          )}
          {view.groups.length === 0 ? (
            !editing && <p className="text-xs text-muted-foreground">{tr('No groups yet.')}</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {view.groups.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center gap-2 p-2" data-testid="split-group">
                  <span className="min-w-0 flex-1 break-words font-medium">{g.name}</span>
                  <span>{g.percent}%</span>
                  <span className="text-xs text-muted-foreground">
                    {tr('{n, plural, =0 {no subs} one {# sub} other {# subs}}', { n: g.members })}
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={tr('Edit {name}', { name: g.name })}
                    onClick={() => setEditing({ id: g.id, name: g.name, percent: g.percent })}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={tr('Remove {name}', { name: g.name })}
                    disabled={busy}
                    onClick={() => deleteGroup(g)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Each sub */}
        <section className="space-y-2" aria-labelledby="split-subs-h">
          <h3 id="split-subs-h" className="font-medium">
            {tr('Each sub')}
          </h3>
          {view.subs.length === 0 ? (
            <p className="text-xs text-muted-foreground">{tr('No sub-affiliates yet.')}</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {tr(
                  'Put a sub in a group, or give them a share of their own (it wins over everything else). Tick several to change them together.',
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label={tr('Find a sub')}
                  className="min-w-0 flex-[1_1_12rem]"
                  placeholder={tr('Find by name or code')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={allChecked}
                    disabled={!choosable.length}
                    onCheckedChange={(on) =>
                      setSelected(on ? new Set(choosable.map((s) => s.id)) : new Set())
                    }
                  />
                  {tr('Select all shown')}
                </label>
              </div>
              {selected.size > 0 && (
                <div
                  className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2"
                  data-testid="bulk-bar"
                >
                  <span className="font-medium">
                    {tr('{n, plural, one {# selected} other {# selected}}', { n: selected.size })}
                  </span>
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
                    <Select value={bulkGroup} onValueChange={setBulkGroup}>
                      <SelectTrigger
                        className="w-40 max-w-full"
                        aria-label={tr('Group for the selected subs')}
                      >
                        <SelectValue placeholder={tr('Choose a group')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_GROUP}>{tr('No group')}</SelectItem>
                        {view.groups.map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name} ({g.percent}%)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      disabled={busy || !bulkGroup}
                      onClick={() =>
                        setSubs([...selected], { groupId: bulkGroup === NO_GROUP ? null : bulkGroup })
                      }
                    >
                      {tr('Put in group')}
                    </Button>
                  </div>
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1">
                    <Input
                      aria-label={tr('Own share for the selected subs (%)')}
                      className="w-20 text-right"
                      inputMode="decimal"
                      placeholder="%"
                      value={bulkShare}
                      onChange={(e) => setBulkShare(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={busy || !valid(bulkShare)}
                      onClick={() => setSubs([...selected], { own: bulkShare.trim() })}
                    >
                      {tr('Set own share')}
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setSubs([...selected], { own: null })}
                  >
                    {tr('Clear own share')}
                  </Button>
                </div>
              )}
              <ul className="divide-y rounded-md border">
                {shown.map((s) => {
                  const staff = s.from === 'STAFF';
                  const draft = drafts[s.id] ?? s.own ?? '';
                  return (
                    <li
                      key={s.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 p-2"
                      data-testid="split-sub"
                    >
                      <Checkbox
                        aria-label={tr('Select {name}', { name: s.name })}
                        checked={selected.has(s.id)}
                        disabled={staff}
                        onCheckedChange={(on) => toggle(s.id, on === true)}
                      />
                      <div className="min-w-0 flex-[1_1_10rem]">
                        <div className="break-words font-medium">{s.name}</div>
                        <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                          <span className="font-mono">{s.referralCode}</span>
                          {s.status === 'PENDING' && (
                            <Badge variant="outline">{tr('Waiting for approval')}</Badge>
                          )}
                          {s.status === 'SUSPENDED' && <Badge variant="outline">{tr('Suspended')}</Badge>}
                        </div>
                      </div>
                      <Select
                        value={s.groupId ?? NO_GROUP}
                        disabled={staff || busy}
                        onValueChange={(v) => setSubs([s.id], { groupId: v === NO_GROUP ? null : v })}
                      >
                        <SelectTrigger className="w-36" aria-label={tr('Group of {name}', { name: s.name })}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_GROUP}>{tr('No group')}</SelectItem>
                          {view.groups.map((g) => (
                            <SelectItem key={g.id} value={g.id}>
                              {g.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="flex items-center gap-1">
                        <Input
                          aria-label={tr('Own share of {name} (%)', { name: s.name })}
                          className="w-20 text-right"
                          inputMode="decimal"
                          placeholder="—"
                          disabled={staff || busy}
                          value={draft}
                          onChange={(e) => setDrafts({ ...drafts, [s.id]: e.target.value })}
                          onKeyDown={(e) => e.key === 'Enter' && saveOwn(s)}
                        />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={tr('Save the share of {name}', { name: s.name })}
                          disabled={staff || busy || draft.trim() === (s.own ?? '')}
                          onClick={() => saveOwn(s)}
                        >
                          <Check className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="min-w-[9rem] text-right text-xs" data-testid="split-now">
                        <div className="text-sm font-medium">
                          {s.current ? tr('{percent}% to you', { percent: s.current }) : tr('No share')}
                        </div>
                        <div className="text-muted-foreground">
                          {sourceText(tr, s, groups)}
                          {s.capped && ` · ${tr('capped at {max}%', { max: view.max })}`}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
