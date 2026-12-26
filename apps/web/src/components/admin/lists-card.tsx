'use client';

/** Program Settings: the lists staff can edit (SET-7), one tab each. */
import { ArrowDown, ArrowUp, List, Loader2, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { forgetLists } from '@/components/admin/reason-picker';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface EditableList {
  key: string;
  label: string;
  help: string;
  maxLength: number;
  entries: string[];
  builtIn: boolean;
}

export function ListsCard({ canManage }: { canManage: boolean }) {
  const [lists, setLists] = useState<EditableList[] | null>(null);
  useEffect(() => {
    fetch('/api/admin/lists')
      .then(async (r) => r.ok && setLists((await r.json()).lists))
      .catch(() => {});
  }, []);
  if (!lists) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <List className="h-5 w-5" />
          Lists
        </CardTitle>
        <CardDescription>
          The choices offered in forms. Removing an entry changes nothing that was saved with it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue={lists[0]?.key}>
          <TabsList className="h-auto flex-wrap">
            {lists.map((l) => (
              <TabsTrigger key={l.key} value={l.key}>
                {l.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {lists.map((l) => (
            <TabsContent key={l.key} value={l.key}>
              <ListEditor list={l} canManage={canManage} onSaved={setLists} />
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}

function ListEditor({
  list,
  canManage,
  onSaved,
}: {
  list: EditableList;
  canManage: boolean;
  onSaved: (l: EditableList[]) => void;
}) {
  const [entry, setEntry] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(entries: string[] | null, done: string) {
    setBusy(true);
    const res = await fetch('/api/admin/lists', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: list.key, entries }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      toast.error(body?.error ?? 'Could not save');
      return false;
    }
    forgetLists();
    onSaved(body.lists);
    toast.success(done);
    return true;
  }
  const move = (i: number, by: number) => {
    const next = [...list.entries];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x as string);
    save(next, 'Order saved');
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{list.help}</p>
      {list.entries.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          No entries
        </p>
      ) : (
        <ul className="divide-y rounded-md border" data-testid={`list-${list.key}`}>
          {list.entries.map((e, i) => (
            <li key={e} className="flex items-center gap-1 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 break-words">{e}</span>
              {canManage && (
                <>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8"
                    aria-label={`Move “${e}” up`}
                    disabled={busy || i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8"
                    aria-label={`Move “${e}” down`}
                    disabled={busy || i === list.entries.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8"
                    aria-label={`Remove “${e}”`}
                    disabled={busy}
                    onClick={() =>
                      save(
                        list.entries.filter((x) => x !== e),
                        `“${e}” removed`,
                      )
                    }
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (entry.trim() && (await save([...list.entries, entry], `“${entry.trim()}” added`)))
              setEntry('');
          }}
        >
          <Input
            className="min-w-48 flex-1"
            aria-label={`New entry for ${list.label}`}
            placeholder="New entry"
            maxLength={list.maxLength}
            value={entry}
            onChange={(e) => setEntry(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={busy || !entry.trim()}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            Add
          </Button>
          {!list.builtIn && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => save(null, 'Built-in entries are back')}
            >
              Back to built-in
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
