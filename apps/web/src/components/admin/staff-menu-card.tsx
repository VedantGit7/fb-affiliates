'use client';

/**
 * Program settings → Staff menu (6.68): the owner hides the pages the programme does not use. A
 * hidden page still opens by its link and through the menu search, and who may open it does not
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

export function StaffMenuCard({ canManage }: { canManage: boolean }) {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/menu', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Could not load the menu choices'))))
      .then((b) => {
        setSaved(b.hidden);
        setHidden(b.hidden);
      })
      .catch((e: Error) => toast.error(e.message));
  }, []);

  const changed = useMemo(
    () => !!saved && (saved.length !== hidden.length || saved.some((u) => !hidden.includes(u))),
    [saved, hidden],
  );

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/menu', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? 'Could not save');
      setSaved(b.hidden);
      setHidden(b.hidden);
      window.dispatchEvent(new CustomEvent(STAFF_MENU_EVENT, { detail: b.hidden }));
      toast.success('Staff menu saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (url: string, shown: boolean) =>
    setHidden((h) => (shown ? h.filter((u) => u !== url) : [...h, url]));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LayoutList className="h-5 w-5" /> Staff menu
        </CardTitle>
        <CardDescription>
          Untick the pages your programme does not use to keep the menu short for everyone. A hidden page
          still opens from its link and from the search (Ctrl+K), and who may open it does not change. Each
          staff member only sees the pages their role allows.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!saved ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {NAV_GROUPS.map((g) => (
                <fieldset key={g.label} className="space-y-2">
                  <legend className="mb-1 text-sm font-medium">{g.label}</legend>
                  {g.items.map((i) => {
                    const fixed = ALWAYS_IN_MENU.includes(i.url);
                    const id = `menu-${i.url.replaceAll('/', '-')}`;
                    return (
                      <div key={i.url} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          id={id}
                          checked={fixed || !hidden.includes(i.url)}
                          disabled={fixed || !canManage}
                          onCheckedChange={(v) => toggle(i.url, v === true)}
                        />
                        <label htmlFor={id} className={fixed ? 'text-muted-foreground' : undefined}>
                          {i.title}
                          {fixed && <span className="ml-1 text-xs">(always shown)</span>}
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
                  Save menu
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setHidden([])}
                  disabled={busy || hidden.length === 0}
                >
                  Show every page
                </Button>
                <span className="text-sm text-muted-foreground">
                  {hidden.length === 0
                    ? 'Every page is shown.'
                    : `${hidden.length} page${hidden.length === 1 ? '' : 's'} hidden.`}
                </span>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
