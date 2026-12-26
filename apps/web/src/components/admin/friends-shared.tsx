'use client';

/** What the refer-a-friend screens share (SPEC RAF-1 to RAF-3): types, loading and wording. */
import type { FriendRewardTerms } from '@fb/shared/friends';
import { Loader2 } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, moneyIn } from '@/components/admin/loyalty-shared';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { FriendAdminView } from '@/lib/friends';
import type { Json } from '@/lib/json';

export type Program = Json<FriendAdminView>;

export const errorText = (e: unknown, fallback = 'Something went wrong') =>
  e instanceof Error ? e.message : fallback;

export const termsText = (t: FriendRewardTerms | null, currency: string): string =>
  !t
    ? 'nothing'
    : t.kind === 'DISCOUNT'
      ? `${t.percent}% off the next challenge`
      : `${moneyIn(currency)(t.cents)} ${t.kind === 'CREDIT' ? 'challenge credit' : 'in cash'}`;

/** A list from the API that reloads when its address changes. */
export function useList<T>(url: string): { data: T | null; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api<T>(url));
    } catch (e) {
      toast.error(errorText(e, 'Could not load the list'));
    }
  }, [url]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, reload };
}

export function Pages({
  page,
  total,
  size,
  onPage,
}: {
  page: number;
  total: number;
  size: number;
  onPage: (n: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return (
    <div className="flex items-center justify-end gap-2 text-sm">
      <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span className="tabular-nums">
        Page {page} of {pages}
      </span>
      <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  );
}

export function Toggle({
  id,
  label,
  help,
  on,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch id={id} checked={on} disabled={disabled} onCheckedChange={onChange} className="mt-0.5" />
      <div className="min-w-0">
        <Label htmlFor={id}>{label}</Label>
        {help && <p className="text-xs text-muted-foreground">{help}</p>}
      </div>
    </div>
  );
}

/** Saves one part of the programme and says what happened. */
export function useSave(onSaved: (p: Program) => void) {
  const [busy, setBusy] = useState(false);
  const save = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await api<{ outcome: string; effectiveFrom: string | null; program: Program }>(
        '/api/admin/friends',
        { method: 'PUT', json: body },
      );
      toast.success(
        {
          saved: 'Saved',
          unchanged: 'Nothing had changed',
          waiting: 'Saved: someone else has to approve it before it counts',
          planned: `Saved: it counts from ${r.effectiveFrom ? new Date(r.effectiveFrom).toLocaleString() : 'the chosen day'}`,
        }[r.outcome] ?? 'Saved',
      );
      onSaved(r.program);
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, save };
}

export function SaveButton({
  busy,
  disabled,
  children,
  ...rest
}: { busy: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button disabled={busy || disabled} {...rest}>
      {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
      {children}
    </Button>
  );
}
