'use client';

/**
 * Coupons → Settings (6.70): the programme's promo code rules. Whether partners may ask for
 * codes, whether staff approve them, whether masters make codes for their subs, the limits and
 * the code format. Each partner can have limits of their own (their page, Plans & campaigns).
 */
import type { CouponSettings } from '@fb/shared/coupons';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { call } from '@/components/admin/coupon-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

type Draft = Omit<CouponSettings, 'blockedWords' | 'defaultMaxUses'> & {
  blockedWords: string;
  defaultMaxUses: string;
};

const toDraft = (s: CouponSettings): Draft => ({
  ...s,
  blockedWords: s.blockedWords.join(', '),
  defaultMaxUses: s.defaultMaxUses == null ? '' : String(s.defaultMaxUses),
});

export function CouponSettingsTab({ canEdit }: { canEdit: boolean }) {
  const [saved, setSaved] = useState<Draft | null>(null);
  const [d, setD] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<{ settings: CouponSettings }>('/api/admin/coupons/settings')
      .then(({ settings }) => {
        setSaved(toDraft(settings));
        setD(toDraft(settings));
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);

  if (!d || !saved) return <Skeleton className="h-64 w-full" />;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const changed = JSON.stringify(d) !== JSON.stringify(saved);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { settings } = await call<{ settings: CouponSettings }>('/api/admin/coupons/settings', {
        method: 'PUT',
        json: {
          ...d,
          maxPercent: Number(d.maxPercent),
          maxFixed: Number(d.maxFixed),
          maxActive: Number(d.maxActive),
          maxDays: Number(d.maxDays),
          minLength: Number(d.minLength),
          maxLength: Number(d.maxLength),
          defaultMaxUses: d.defaultMaxUses ? Number(d.defaultMaxUses) : null,
          blockedWords: d.blockedWords
            .split(/[\s,;]+/)
            .map((w) => w.trim())
            .filter(Boolean),
        },
      });
      setSaved(toDraft(settings));
      setD(toDraft(settings));
      toast.success('Promo code rules saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggles: [keyof Draft & ('partnerRequests' | 'needsApproval' | 'masterCodes'), string, string][] = [
    [
      'partnerRequests',
      'Partners may ask for codes',
      'Partners ask for a code of their own on their Promo codes page.',
    ],
    [
      'needsApproval',
      'Requests need staff approval',
      'Off: a request within the limits goes live at once. Staff still see every code and can pause or end it.',
    ],
    [
      'masterCodes',
      'Masters may make codes for their sub-affiliates',
      'For one sub, several or a group, within the master’s limits. Approval as above.',
    ],
  ];
  const number = (k: keyof Draft, label: string, hint: string, step = '1') => (
    <div className="space-y-1.5">
      <Label htmlFor={`cs-${k}`}>{label}</Label>
      <Input
        id={`cs-${k}`}
        type="number"
        step={step}
        disabled={!canEdit}
        value={String(d[k])}
        onChange={(e) => set(k, e.target.value as never)}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who may make codes</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {toggles.map(([k, label, hint]) => (
            <div key={k} className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor={`cs-${k}`}>{label}</Label>
                <p className="text-sm text-muted-foreground">{hint}</p>
              </div>
              <Switch
                id={`cs-${k}`}
                disabled={!canEdit}
                checked={d[k] as boolean}
                onCheckedChange={(v) => set(k, v)}
              />
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Limits for what partners ask for</CardTitle>
          <CardDescription>
            Staff are not held to these. A partner can have limits of their own on their page.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {number('maxPercent', 'Highest percentage discount (%)', 'e.g. 20', '0.5')}
          {number('maxFixed', 'Highest fixed discount ($)', 'e.g. 50', '0.01')}
          {number('maxActive', 'Codes a partner may have at once', 'Live and waiting codes, e.g. 3')}
          {number('maxDays', 'Longest a code may last (days)', 'A code without an end gets this, e.g. 90')}
          <div className="space-y-1.5">
            <Label htmlFor="cs-defaultMaxUses">Most uses for a requested code</Label>
            <Input
              id="cs-defaultMaxUses"
              type="number"
              min="1"
              placeholder="No limit"
              disabled={!canEdit}
              value={d.defaultMaxUses}
              onChange={(e) => set('defaultMaxUses', e.target.value)}
            />
            <p className="text-xs text-muted-foreground">When the partner gives none. Empty: no limit.</p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Code format</CardTitle>
          <CardDescription>Codes are letters, digits and hyphens, kept in capitals.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {number('minLength', 'Shortest code', 'e.g. 4')}
          {number('maxLength', 'Longest code', 'e.g. 20')}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="cs-blocked">Words a code may not contain</Label>
            <Textarea
              id="cs-blocked"
              rows={3}
              disabled={!canEdit}
              value={d.blockedWords}
              onChange={(e) => set('blockedWords', e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Separated by commas or spaces, e.g. ADMIN, STAFF, FREE.
            </p>
          </div>
        </CardContent>
      </Card>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {canEdit ? (
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={!changed || busy} onClick={() => setD(saved)}>
            Undo changes
          </Button>
          <Button disabled={!changed || busy} onClick={save}>
            Save rules
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Staff who manage promo codes for every partner change these.
        </p>
      )}
    </div>
  );
}
