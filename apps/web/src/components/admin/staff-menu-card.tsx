'use client';

/**
 * The staff menu choices (6.68, 6.69).
 * - Program settings → Staff menu: the owner hides the pages the programme does not use, for everyone.
 * - My menu (from the person's own menu at the bottom of the sidebar): each staff member hides more
 *   pages from their own menu; the pages hidden for everyone show as such.
 * A hidden page still opens by its link and through the menu search, and who may open it does not
 * change. Dashboard, Program settings and Settings always stay in the menu.
 */
import { LayoutList } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { ALWAYS_IN_MENU, NAV_GROUPS, STAFF_MENU_EVENT } from '@/lib/admin-nav';

interface Choices {
  programme: string[];
  mine: string[];
  hidden: string[];
}

/** The checkboxes and buttons; `scope` says whose menu they change */
export function StaffMenuChoices({
  scope,
  canManage = true,
  canOpen,
  onSaved,
}: {
  scope: 'everyone' | 'mine';
  canManage?: boolean;
  /** Only the pages this person may open (their own menu) */
  canOpen?: (url: string) => boolean;
  onSaved?: () => void;
}) {
  const [loaded, setLoaded] = useState<Choices | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const pick = (c: Choices) => (scope === 'everyone' ? c.programme : c.mine);

  useEffect(() => {
    fetch('/api/admin/menu', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Could not load the menu choices'))))
      .then((b: Choices) => {
        setLoaded(b);
        setHidden(scope === 'everyone' ? b.programme : b.mine);
      })
      .catch((e: Error) => toast.error(e.message));
  }, [scope]);

  const saved = loaded ? pick(loaded) : null;
  const changed = useMemo(
    () => !!saved && (saved.length !== hidden.length || saved.some((u) => !hidden.includes(u))),
    [saved, hidden],
  );
  const forEveryone = scope === 'mine' ? (loaded?.programme ?? []) : [];

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/menu', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scope === 'everyone' ? { hidden } : { mine: hidden }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? 'Could not save');
      setLoaded(b);
      setHidden(pick(b));
      window.dispatchEvent(new CustomEvent(STAFF_MENU_EVENT, { detail: b.hidden }));
      toast.success(scope === 'everyone' ? 'Staff menu saved' : 'Your menu is saved');
      onSaved?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (url: string, shown: boolean) =>
    setHidden((h) => (shown ? h.filter((u) => u !== url) : [...h, url]));

  if (!loaded) return <Skeleton className="h-40 w-full" />;
  const groups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((i) => !canOpen || canOpen(i.url)),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {groups.map((g) => (
          <fieldset key={g.label} className="space-y-2">
            <legend className="mb-1 text-sm font-medium">{g.label}</legend>
            {g.items.map((i) => {
              const fixed = ALWAYS_IN_MENU.includes(i.url);
              const everyone = forEveryone.includes(i.url);
              const id = `${scope}-menu-${i.url.replaceAll('/', '-')}`;
              return (
                <div key={i.url} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={id}
                    checked={fixed || (!everyone && !hidden.includes(i.url))}
                    disabled={fixed || everyone || !canManage}
                    onCheckedChange={(v) => toggle(i.url, v === true)}
                  />
                  <label htmlFor={id} className={fixed || everyone ? 'text-muted-foreground' : undefined}>
                    {i.title}
                    {fixed && <span className="ml-1 text-xs">(always shown)</span>}
                    {everyone && <span className="ml-1 text-xs">(hidden for everyone)</span>}
                  </label>
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} disabled={busy || !changed}>
            {scope === 'everyone' ? 'Save menu' : 'Save my menu'}
          </Button>
          <Button variant="outline" onClick={() => setHidden([])} disabled={busy || hidden.length === 0}>
            Show every page
          </Button>
          <span className="text-sm text-muted-foreground">
            {hidden.length === 0
              ? scope === 'everyone'
                ? 'Every page is shown.'
                : 'You hid no pages of your own.'
              : `${hidden.length} page${hidden.length === 1 ? '' : 's'} hidden${scope === 'mine' ? ' by you' : ''}.`}
          </span>
        </div>
      )}
    </div>
  );
}

export function StaffMenuCard({ canManage }: { canManage: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LayoutList className="h-5 w-5" /> Staff menu
        </CardTitle>
        <CardDescription>
          Untick the pages your programme does not use to keep the menu short for everyone. Each staff member
          can hide more pages from their own menu (My menu, under their name at the bottom of the menu). A
          hidden page still opens from its link and from the search (Ctrl+K), and who may open it does not
          change. Each staff member only sees the pages their role allows.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <StaffMenuChoices scope="everyone" canManage={canManage} />
      </CardContent>
    </Card>
  );
}
