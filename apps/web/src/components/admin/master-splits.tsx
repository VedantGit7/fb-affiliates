'use client';

/**
 * Staff and the splits partners set for their own subs (MT-4, see lib/master-splits): the
 * programme's switch and highest share (Partners → Approval queue), a master's choices and their
 * own highest share (their Sub-affiliates tab), and handing a sub's split back to their master.
 */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: { 'content-type': 'application/json' }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const changedText = (n: number) =>
  n === 0 ? 'no sub’s share changed' : n === 1 ? '1 sub’s share changed' : `${n} subs’ shares changed`;

/** The programme's switch and highest share, as one row of the partner settings card. */
export function MasterSplitsRow({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<{ enabled: boolean; max: string } | null>(null);
  const [max, setMax] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call<{ enabled: boolean; max: string }>('/api/admin/master-splits')
      .then((d) => {
        setData(d);
        setMax(d.max);
      })
      .catch((e) => toast.error(e.message));
  }, []);

  const save = async (body: { enabled?: boolean; max?: string }) => {
    setBusy(true);
    try {
      const d = await call<{ enabled: boolean; max: string; changed: number }>('/api/admin/master-splits', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      setData(d);
      setMax(d.max);
      toast.success(
        `${body.enabled === undefined ? `Highest share ${d.max}%` : d.enabled ? 'Partners set their subs’ split' : 'Only staff set splits'}: ${changedText(d.changed)}`,
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  return (
    <CardContent
      className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm"
      data-testid="master-splits-setting"
    >
      <div className="min-w-0 flex-[1_1_18rem]">
        <div className="font-medium">Partners set their subs’ split</div>
        <div className="text-muted-foreground">
          {data.enabled
            ? `On: each partner chooses the share of their subs’ commission that goes to them (for all their subs, by group or per sub), up to ${data.max}%. The programme pays the same; subs are told when their share changes. A split you set by hand on a sub stays yours.`
            : 'Off: only staff set splits. Turning it off ends the splits partners set, from now.'}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {data.enabled && (
          <div className="flex items-center gap-1">
            <Label htmlFor="master-split-max" className="text-xs text-muted-foreground">
              Highest share
            </Label>
            <Input
              id="master-split-max"
              className="w-20 text-right"
              inputMode="decimal"
              value={max}
              disabled={!canManage || busy}
              onChange={(e) => setMax(e.target.value)}
            />
            <span className="text-muted-foreground">%</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!canManage || busy || !max.trim() || max.trim() === data.max}
              onClick={() => save({ max: max.trim() })}
            >
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </div>
        )}
        <Switch
          aria-label="Partners set their subs’ split"
          checked={data.enabled}
          disabled={!canManage || busy}
          onCheckedChange={(on) => save({ enabled: on })}
        />
      </div>
    </CardContent>
  );
}

interface ChoicesData {
  ownMax: string | null;
  splitByStaff: boolean;
  hasMaster: boolean;
  choices: {
    enabled: boolean;
    max: string;
    all: string | null;
    groups: { id: string; name: string; percent: string; members: number }[];
    subsWithOwn: number;
    subsWithStaffSplit: number;
  };
}

/** On a master's profile: what they chose for their subs, and a highest share of their own. */
export function SplitChoicesCard({
  id,
  referralCode,
  canManage,
}: {
  id: string;
  referralCode: string;
  canManage: boolean;
}) {
  const [data, setData] = useState<ChoicesData | null>(null);
  const [max, setMax] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    call<ChoicesData>(`/api/admin/affiliates/${id}/split-choices`)
      .then((d) => {
        setData(d);
        setMax(d.ownMax ?? '');
      })
      .catch((e) => toast.error(e.message));
  }, [id]);
  useEffect(load, [load]);

  const save = async (value: string | null) => {
    setBusy(true);
    try {
      const d = await call<ChoicesData & { changed: number }>(`/api/admin/affiliates/${id}/split-choices`, {
        method: 'PUT',
        body: JSON.stringify({ max: value }),
      });
      setData(d);
      setMax(d.ownMax ?? '');
      toast.success(
        `${value ? `${referralCode} may take up to ${value}%` : 'The programme’s highest share applies'}: ${changedText(d.changed)}`,
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Skeleton className="h-24 w-full" />;
  const c = data.choices;
  return (
    <Card data-testid="split-choices">
      <CardHeader>
        <CardTitle className="text-base">Splits {referralCode} sets</CardTitle>
        <CardDescription>
          {c.enabled
            ? `${referralCode} chooses the share of their subs’ commission that goes to them, up to ${c.max}%.`
            : 'Partners do not set their subs’ split in this programme (Partners → Approval queue).'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <ul className="space-y-1">
          <li>
            For all subs: <span className="font-medium">{c.all != null ? `${c.all}%` : 'none'}</span>
          </li>
          <li>
            Groups:{' '}
            {c.groups.length
              ? c.groups.map((g) => `${g.name} ${g.percent}% (${g.members})`).join(', ')
              : 'none'}
          </li>
          <li>Subs with their own share: {c.subsWithOwn}</li>
          {c.subsWithStaffSplit > 0 && <li>Subs whose split you set by hand: {c.subsWithStaffSplit}</li>}
        </ul>
        {canManage && (
          <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
            <div className="space-y-1">
              <Label htmlFor="own-split-max" className="text-xs">
                Highest share for {referralCode} (%)
              </Label>
              <Input
                id="own-split-max"
                className="w-28"
                inputMode="decimal"
                placeholder="Programme’s"
                value={max}
                onChange={(e) => setMax(e.target.value)}
              />
            </div>
            <Button size="sm" disabled={busy || !max.trim()} onClick={() => save(max.trim())}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
            {data.ownMax && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>
                Use the programme’s
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** On a sub's split card: staff set it by hand, so it is theirs until they hand it back. */
export function HandBack({ id, canManage, onDone }: { id: string; canManage: boolean; onDone: () => void }) {
  const [data, setData] = useState<ChoicesData | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    call<ChoicesData>(`/api/admin/affiliates/${id}/split-choices`)
      .then(setData)
      .catch(() => {});
  }, [id]);
  useEffect(load, [load]);
  if (!data?.hasMaster) return null;
  const handBack = async () => {
    setBusy(true);
    try {
      await call(`/api/admin/affiliates/${id}/split-choices`, {
        method: 'PUT',
        body: JSON.stringify({ handBack: true }),
      });
      toast.success('The master decides this split again');
      load();
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-md bg-muted/50 p-2 text-xs" data-testid="split-owner">
      {data.splitByStaff ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>You set this split by hand, so the master’s own choices do not apply to this sub.</span>
          {canManage && (
            <Button size="sm" variant="outline" disabled={busy} onClick={handBack}>
              Let the master decide
            </Button>
          )}
        </div>
      ) : (
        <span>
          {data.choices.enabled
            ? 'The master chooses this split (programme switch on). Saving a split here makes it yours instead.'
            : 'Saving a split here sets it by hand.'}
        </span>
      )}
    </div>
  );
}
