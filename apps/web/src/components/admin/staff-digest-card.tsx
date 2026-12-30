'use client';

/**
 * A staff member's daily summary email (6.69): on or off, and the hour. Lists what it would hold
 * for them (their role decides); sent only on days when something waits.
 */
import { Mail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

interface Digest {
  on: boolean;
  hour: number;
  timeZone: string;
  lastAt: string | null;
  lines: string[];
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function StaffDigestCard() {
  const [saved, setSaved] = useState<Digest | null>(null);
  const [on, setOn] = useState(false);
  const [hour, setHour] = useState(8);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/digest', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Could not load the daily summary'))))
      .then((d: Digest) => {
        setSaved(d);
        setOn(d.on);
        setHour(d.hour);
      })
      .catch((e: Error) => toast.error(e.message));
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/digest', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on, hour }),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? 'Could not save');
      setSaved(b);
      toast.success(
        b.on ? `You get the summary each day at ${hourLabel(b.hour)}` : 'Daily summary turned off',
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changed = !!saved && (saved.on !== on || (on && saved.hour !== hour));

  return (
    <Card data-testid="staff-digest">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Mail className="h-4 w-4" /> Daily summary by email
        </CardTitle>
        <CardDescription>
          One email a day with what waits for you, for the partners you can see. It is not sent on a day when
          nothing waits.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!saved ? (
          <Skeleton className="h-20 w-full" />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch id="digest-on" checked={on} onCheckedChange={setOn} />
                <Label htmlFor="digest-on">Send me the daily summary</Label>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor="digest-hour" className={on ? undefined : 'text-muted-foreground'}>
                  At
                </Label>
                <Select value={String(hour)} onValueChange={(v) => setHour(Number(v))} disabled={!on}>
                  <SelectTrigger id="digest-hour" className="w-28" aria-label="Hour of the daily summary">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 24 }, (_, h) => (
                      <SelectItem key={h} value={String(h)}>
                        {hourLabel(h)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="text-xs text-muted-foreground">{saved.timeZone} time</span>
              </div>
              <Button onClick={save} disabled={busy || !changed}>
                Save
              </Button>
            </div>
            <div className="text-sm text-muted-foreground">
              {saved.lines.length ? (
                <>It counts: {saved.lines.map((l) => l.charAt(0).toLowerCase() + l.slice(1)).join(', ')}.</>
              ) : (
                'Your role has nothing that waits for staff, so the summary would stay empty.'
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
