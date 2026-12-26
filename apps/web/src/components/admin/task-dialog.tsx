'use client';

/**
 * Add or change a partner task (ADM-8): title, details, due date, who does it and when to remind
 * them by email. Used on the partner's Notes tab and on Admin → Tasks.
 */
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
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
import { Textarea } from '@/components/ui/textarea';

export interface Task {
  id: string;
  title: string;
  details: string | null;
  status: 'OPEN' | 'DONE';
  dueAt: string | null;
  remindAt: string | null;
  remindedAt: string | null;
  createdAt: string;
  completedAt: string | null;
  overdue: boolean;
  assignee: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  completedBy: { id: string; name: string } | null;
  partner: { id: string; name: string; code: string };
}

export interface StaffOption {
  id: string;
  name: string;
}

/** A date as the value of a datetime-local input (local time), and back. */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function TaskDialog({
  open,
  onOpenChange,
  affiliateId,
  task,
  staff,
  me,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** For a new task */
  affiliateId?: string;
  /** For a change */
  task?: Task | null;
  staff: StaffOption[];
  me: string | null;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [remindAt, setRemindAt] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? '');
    setDetails(task?.details ?? '');
    setDueAt(toLocalInput(task?.dueAt));
    setRemindAt(toLocalInput(task?.remindAt));
    // New tasks go to the person making them, if they can be given one
    setAssigneeId(task ? (task.assignee?.id ?? '') : staff.some((s) => s.id === me) ? (me ?? '') : '');
  }, [open, task, staff, me]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const body = {
      title,
      details: details || null,
      dueAt: fromLocalInput(dueAt),
      remindAt: fromLocalInput(remindAt),
      assigneeId: assigneeId || null,
    };
    const res = await fetch(
      task ? `/api/admin/tasks/${task.id}` : `/api/admin/affiliates/${affiliateId}/tasks`,
      {
        method: task ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    const out = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return toast.error(out.error ?? 'Could not save the task');
    toast.success(task ? 'Task saved' : 'Task added');
    onOpenChange(false);
    onSaved();
  }

  // Someone no longer in the list (left, or lost access) still shows as the current assignee
  const options =
    task?.assignee && !staff.some((s) => s.id === task.assignee?.id) ? [...staff, task.assignee] : staff;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{task ? 'Change the task' : 'Add a task'}</DialogTitle>
            <DialogDescription>
              Only staff see tasks. The person it is given to gets an email at the reminder time.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="task-title">Task</Label>
            <Input
              id="task-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              placeholder="e.g. Call about the May campaign"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-details">Details (optional)</Label>
            <Textarea
              id="task-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              maxLength={2000}
              rows={3}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="task-due">Due</Label>
              <Input
                id="task-due"
                type="datetime-local"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="task-remind">Remind by email at</Label>
              <Input
                id="task-remind"
                type="datetime-local"
                value={remindAt}
                max={dueAt || undefined}
                onChange={(e) => setRemindAt(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="task-assignee">Given to</Label>
            <select
              id="task-assignee"
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              value={assigneeId}
              onChange={(e) => setAssigneeId(e.target.value)}
            >
              <option value="">Nobody (the reminder goes to whoever made it)</option>
              {options.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.id === me ? ' (you)' : ''}
                </option>
              ))}
            </select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !title.trim()}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {task ? 'Save task' : 'Add task'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
