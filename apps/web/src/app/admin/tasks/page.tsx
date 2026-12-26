'use client';

/**
 * Tasks on partners across the programme (SPEC ADM-8): yours by default, or anyone's; open or
 * done; overdue, due today or this week. Only partners in your data scope. Tasks are added on a
 * partner's Notes & tasks tab.
 */
import { RefreshCw } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { type StaffOption, type Task, TaskDialog } from '@/components/admin/task-dialog';
import { TaskList } from '@/components/admin/task-list';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';

interface Data {
  tasks: Task[];
  counts: { openMine: number; overdueMine: number };
  staff: StaffOption[];
}

const DUE = [
  ['', 'Any time'],
  ['overdue', 'Overdue'],
  ['today', 'Due today or earlier'],
  ['week', 'Due within 7 days'],
] as const;

function TasksPage() {
  const { user } = useAuth();
  const router = useRouter();
  const search = useSearchParams();
  const assignee = search.get('assignee') ?? 'me';
  const status = search.get('status') === 'DONE' ? 'DONE' : 'OPEN';
  const due = search.get('due') ?? '';
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<{ task: Task; staff: StaffOption[] } | null>(null);
  const can = (p: string) => !!user?.permissions?.includes(p);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ assignee, status, ...(due && { due }) });
    const res = await fetch(`/api/admin/tasks?${q}`);
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(body.error ?? 'Could not load tasks');
  }, [assignee, status, due]);
  useEffect(() => {
    load();
  }, [load]);

  function setFilter(key: string, value: string) {
    const q = new URLSearchParams(search.toString());
    if (value) q.set(key, value);
    else q.delete(key);
    router.replace(`/admin/tasks?${q}`);
  }

  // Who a task can be given to depends on its partner, so ask when changing one
  async function edit(task: Task) {
    const res = await fetch(`/api/admin/affiliates/${task.partner.id}/notes`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(body.error ?? 'Could not open the task');
    setEditing({ task, staff: body.staff ?? [] });
  }

  const select = 'h-9 w-full rounded-md border bg-background px-3 text-sm';
  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Tasks</h1>
          <p className="text-sm text-muted-foreground">
            Follow-ups on partners. Add a task on a partner’s Notes & tasks tab; reminders arrive by email.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load}>
          <RefreshCw className="mr-2 h-4 w-4" /> Refresh
        </Button>
      </div>

      {data && (
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            className="rounded-lg border p-4 text-left hover:bg-muted/50"
            onClick={() => router.replace('/admin/tasks')}
          >
            <div className="text-xs text-muted-foreground">Your open tasks</div>
            <div className="text-2xl font-semibold">{data.counts.openMine}</div>
          </button>
          <button
            type="button"
            className="rounded-lg border p-4 text-left hover:bg-muted/50"
            onClick={() => router.replace('/admin/tasks?due=overdue')}
          >
            <div className="text-xs text-muted-foreground">Yours overdue</div>
            <div className={`text-2xl font-semibold ${data.counts.overdueMine ? 'text-destructive' : ''}`}>
              {data.counts.overdueMine}
            </div>
          </button>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{status === 'OPEN' ? 'Open tasks' : 'Done tasks'}</CardTitle>
          <CardDescription>
            Open tasks are sorted by due date; tasks with no due date come last.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="f-assignee">For</Label>
              <select
                id="f-assignee"
                className={select}
                value={assignee}
                onChange={(e) => setFilter('assignee', e.target.value === 'me' ? '' : e.target.value)}
              >
                <option value="me">You</option>
                <option value="all">Everyone</option>
                {data?.staff
                  .filter((s) => s.id !== user?.id)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="f-due">Due</Label>
              <select
                id="f-due"
                className={select}
                value={due}
                onChange={(e) => setFilter('due', e.target.value)}
              >
                {DUE.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="f-status">Status</Label>
              <select
                id="f-status"
                className={select}
                value={status}
                onChange={(e) => setFilter('status', e.target.value === 'OPEN' ? '' : e.target.value)}
              >
                <option value="OPEN">Open</option>
                <option value="DONE">Done</option>
              </select>
            </div>
          </div>
          {!data ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <TaskList
              tasks={data.tasks}
              canWrite={can('affiliates.notes')}
              canManage={can('affiliates.manage')}
              me={user?.id ?? null}
              showPartner
              onEdit={edit}
              onChanged={load}
              empty={
                status === 'OPEN'
                  ? 'No open tasks here. Add one on a partner’s Notes & tasks tab.'
                  : 'No done tasks here.'
              }
            />
          )}
        </CardContent>
      </Card>

      <TaskDialog
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        task={editing?.task ?? null}
        staff={editing?.staff ?? []}
        me={user?.id ?? null}
        onSaved={load}
      />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="m-6 h-64" />}>
      <TasksPage />
    </Suspense>
  );
}
