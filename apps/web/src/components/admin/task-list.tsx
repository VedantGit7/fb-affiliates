'use client';

/**
 * A list of partner tasks (ADM-8) with complete / reopen, change and delete. On Admin → Tasks it
 * also names the partner of each task.
 */
import { Bell, CalendarClock, MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { Task } from './task-dialog';

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function TaskList({
  tasks,
  canWrite,
  canManage,
  me,
  showPartner,
  onEdit,
  onChanged,
  empty,
}: {
  tasks: Task[];
  canWrite: boolean;
  canManage: boolean;
  me: string | null;
  showPartner?: boolean;
  onEdit: (t: Task) => void;
  onChanged: () => void;
  empty: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  async function patch(t: Task, body: Record<string, unknown>, done: string) {
    setBusy(t.id);
    const res = await fetch(`/api/admin/tasks/${t.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(out.error ?? 'Could not change the task');
    toast.success(done);
    onChanged();
  }

  async function remove(t: Task) {
    if (!window.confirm(`Delete the task “${t.title}”?`)) return;
    setBusy(t.id);
    const res = await fetch(`/api/admin/tasks/${t.id}`, { method: 'DELETE' });
    const out = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(out.error ?? 'Could not delete the task');
    toast.success('Task deleted');
    onChanged();
  }

  if (!tasks.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y rounded-md border" data-testid="task-list">
      {tasks.map((t) => {
        const done = t.status === 'DONE';
        return (
          <li key={t.id} className="flex items-start gap-3 p-3">
            <Checkbox
              className="mt-0.5"
              checked={done}
              disabled={!canWrite || busy === t.id}
              aria-label={done ? `Reopen ${t.title}` : `Mark ${t.title} done`}
              onCheckedChange={(v) =>
                patch(t, { status: v ? 'DONE' : 'OPEN' }, v ? 'Task done' : 'Task reopened')
              }
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className={cn('break-words font-medium', done && 'text-muted-foreground line-through')}>
                {t.title}
              </div>
              {t.details && (
                <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{t.details}</p>
              )}
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {showPartner && (
                  <Link
                    href={`/admin/partners/${t.partner.id}?tab=notes`}
                    className="font-medium text-foreground hover:underline"
                  >
                    {t.partner.name} ({t.partner.code})
                  </Link>
                )}
                {t.dueAt && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1',
                      t.overdue && 'font-medium text-destructive',
                    )}
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                    {t.overdue ? 'Overdue: ' : 'Due '}
                    {when(t.dueAt)}
                  </span>
                )}
                {t.remindAt && !done && (
                  <span className="inline-flex items-center gap-1">
                    <Bell className="h-3.5 w-3.5" />
                    {t.remindedAt ? 'Reminder sent' : `Reminder ${when(t.remindAt)}`}
                  </span>
                )}
                <span>
                  {t.assignee
                    ? `For ${t.assignee.id === me ? 'you' : t.assignee.name}`
                    : 'Not given to anyone'}
                </span>
                {done && t.completedAt && (
                  <span>
                    Done {when(t.completedAt)}
                    {t.completedBy ? ` by ${t.completedBy.name}` : ''}
                  </span>
                )}
              </div>
            </div>
            {canWrite && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Actions for ${t.title}`}
                    disabled={busy === t.id}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {!done && (
                    <DropdownMenuItem onSelect={() => onEdit(t)}>
                      <Pencil className="mr-2 h-4 w-4" /> Change
                    </DropdownMenuItem>
                  )}
                  {done && (
                    <DropdownMenuItem onSelect={() => patch(t, { status: 'OPEN' }, 'Task reopened')}>
                      <RotateCcw className="mr-2 h-4 w-4" /> Reopen
                    </DropdownMenuItem>
                  )}
                  {(t.createdBy?.id === me || canManage) && (
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onSelect={() => remove(t)}
                    >
                      <Trash2 className="mr-2 h-4 w-4" /> Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        );
      })}
    </ul>
  );
}
