'use client';

/**
 * The partner page's Notes tab (ADM-8, ADM-3): tasks with due dates and reminders, and notes
 * (pinned ones first). Staff only; the partner never sees any of it.
 */
import { Loader2, MoreHorizontal, Pencil, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { type StaffOption, type Task, TaskDialog } from './task-dialog';
import { TaskList } from './task-list';

interface Note {
  id: string;
  body: string;
  pinned: boolean;
  createdAt: string;
  editedAt: string | null;
  author: { id: string; name: string } | null;
}

interface Data {
  notes: Note[];
  tasks: Task[];
  staff: StaffOption[];
  me: string | null;
  can: { write: boolean; manage: boolean };
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function NotesTab({ id, active }: { id: string; active: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState('');
  const [pin, setPin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [taskDialog, setTaskDialog] = useState<{ task: Task | null } | null>(null);
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/affiliates/${id}/notes`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(body.error ?? 'Could not load notes');
  }, [id]);
  useEffect(() => {
    if (active && !data) load();
  }, [active, data, load]);

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await fetch(`/api/admin/affiliates/${id}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: draft, pinned: pin }),
    });
    const out = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return toast.error(out.error ?? 'Could not save the note');
    setDraft('');
    setPin(false);
    toast.success('Note added');
    load();
  }

  async function changeNote(n: Note, body: Record<string, unknown>, done: string) {
    const res = await fetch(`/api/admin/affiliates/${id}/notes/${n.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not change the note');
    toast.success(done);
    setEditing(null);
    load();
  }

  async function deleteNote(n: Note) {
    if (!window.confirm('Delete this note? This cannot be undone.')) return;
    const res = await fetch(`/api/admin/affiliates/${id}/notes/${n.id}`, { method: 'DELETE' });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(out.error ?? 'Could not delete the note');
    toast.success('Note deleted');
    load();
  }

  if (!data)
    return (
      <div className="space-y-3">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );

  const open = data.tasks.filter((t) => t.status === 'OPEN');
  const done = data.tasks.filter((t) => t.status === 'DONE');
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1.5">
            <CardTitle>Tasks</CardTitle>
            <CardDescription>
              {open.length ? `${open.length} open` : 'Nothing open'}. Reminders are emailed to the person a
              task is given to.
            </CardDescription>
          </div>
          {data.can.write && (
            <Button size="sm" onClick={() => setTaskDialog({ task: null })}>
              <Plus className="mr-1 h-4 w-4" /> Add task
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          <TaskList
            tasks={open}
            canWrite={data.can.write}
            canManage={data.can.manage}
            me={data.me}
            onEdit={(t) => setTaskDialog({ task: t })}
            onChanged={load}
            empty="No open tasks."
          />
          {done.length > 0 && (
            <>
              <Button variant="link" className="h-auto p-0 text-sm" onClick={() => setShowDone((v) => !v)}>
                {showDone ? 'Hide' : 'Show'} {done.length} done
              </Button>
              {showDone && (
                <TaskList
                  tasks={done}
                  canWrite={data.can.write}
                  canManage={data.can.manage}
                  me={data.me}
                  onEdit={(t) => setTaskDialog({ task: t })}
                  onChanged={load}
                  empty=""
                />
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Notes</CardTitle>
          <CardDescription>
            Staff only; the partner never sees notes. Pinned notes stay at the top.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.can.write && (
            <form onSubmit={addNote} className="space-y-2">
              <Label htmlFor="note-body" className="sr-only">
                New note
              </Label>
              <Textarea
                id="note-body"
                placeholder="Write a note…"
                value={draft}
                maxLength={5000}
                rows={3}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={pin}
                    onCheckedChange={(v) => setPin(v === true)}
                    aria-label="Pin to the top"
                  />
                  Pin to the top
                </label>
                <Button type="submit" size="sm" disabled={saving || !draft.trim()}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Add note
                </Button>
              </div>
            </form>
          )}
          {data.notes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No notes yet.</p>
          ) : (
            <ul className="space-y-3" data-testid="note-list">
              {data.notes.map((n) => {
                const mine = !!n.author && n.author.id === data.me;
                return (
                  <li key={n.id} className="rounded-md border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        {n.pinned && (
                          <Badge variant="secondary" className="gap-1">
                            <Pin className="h-3 w-3" /> Pinned
                          </Badge>
                        )}
                        <span className="font-medium text-foreground">
                          {n.author?.name ?? 'Former staff'}
                        </span>
                        <span>{when(n.createdAt)}</span>
                        {n.editedAt && <span>(edited)</span>}
                      </div>
                      {data.can.write && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="-my-1 h-7 w-7"
                              aria-label="Note actions"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() =>
                                changeNote(
                                  n,
                                  { pinned: !n.pinned },
                                  n.pinned ? 'Note unpinned' : 'Note pinned',
                                )
                              }
                            >
                              {n.pinned ? (
                                <PinOff className="mr-2 h-4 w-4" />
                              ) : (
                                <Pin className="mr-2 h-4 w-4" />
                              )}
                              {n.pinned ? 'Unpin' : 'Pin to the top'}
                            </DropdownMenuItem>
                            {mine && (
                              <DropdownMenuItem onSelect={() => setEditing({ id: n.id, body: n.body })}>
                                <Pencil className="mr-2 h-4 w-4" /> Edit
                              </DropdownMenuItem>
                            )}
                            {(mine || data.can.manage) && (
                              <DropdownMenuItem
                                className="text-destructive focus:text-destructive"
                                onSelect={() => deleteNote(n)}
                              >
                                <Trash2 className="mr-2 h-4 w-4" /> Delete
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                    {editing?.id === n.id ? (
                      <div className="mt-2 space-y-2">
                        <Textarea
                          aria-label="Edit note"
                          value={editing.body}
                          maxLength={5000}
                          rows={3}
                          onChange={(e) => setEditing({ id: n.id, body: e.target.value })}
                        />
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            disabled={!editing.body.trim()}
                            onClick={() => changeNote(n, { body: editing.body }, 'Note saved')}
                          >
                            Save note
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{n.body}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <TaskDialog
        open={!!taskDialog}
        onOpenChange={(o) => !o && setTaskDialog(null)}
        affiliateId={id}
        task={taskDialog?.task ?? null}
        staff={data.staff}
        me={data.me}
        onSaved={load}
      />
    </div>
  );
}
