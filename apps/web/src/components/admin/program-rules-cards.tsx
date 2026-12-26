'use client';

/**
 * Program Settings: which partner a sale belongs to (first or last click, window, promo codes, the
 * link parameter) and the time zone reports count days in (SET-1, BEY-2).
 */
import { timeZones, zoneName } from '@fb/shared/time-zone';
import { Clock, Loader2, MousePointerClick, Save } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { rememberReportZone } from '@/lib/report-zone';

interface Rules {
  attributionModel: 'LAST_CLICK' | 'FIRST_CLICK';
  attributionWindowDays: number;
  promoCodeBeatsClick: boolean;
  duplicateClickMinutes: number;
  referralParam: string;
  oldReferralParams: string[];
  timeZone: string;
}
interface View {
  rules: Rules;
  rebuilding: boolean;
  landingUrl: string;
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';

export function ProgramRulesCards({
  canManage,
  onRules,
}: {
  canManage: boolean;
  onRules?: (r: Rules) => void;
}) {
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState<Rules | null>(null);
  const [busy, setBusy] = useState<'rules' | 'zone' | null>(null);
  const zones = useMemo(() => timeZones(), []);

  function take(v: View) {
    setView(v);
    setForm(v.rules);
    onRules?.(v.rules);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the page opens
  useEffect(() => {
    fetch('/api/admin/program-rules')
      .then(async (r) => r.ok && take(await r.json()))
      .catch(() => {});
  }, []);
  // Until the totals are built in the new zone, look again every few seconds
  const rebuilding = !!view?.rebuilding;
  useEffect(() => {
    if (!rebuilding) return;
    const t = setInterval(async () => {
      const r = await fetch('/api/admin/program-rules').catch(() => null);
      if (r?.ok) {
        const v: View = await r.json();
        setView((old) => old && { ...old, rebuilding: v.rebuilding });
      }
    }, 3000);
    return () => clearInterval(t);
  }, [rebuilding]);

  async function save(part: 'rules' | 'zone', body: Partial<Rules>, done: string) {
    setBusy(part);
    const res = await fetch('/api/admin/program-rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    const answer = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok) return toast.error(answer?.error ?? 'Could not save');
    // The other card may hold changes not saved yet
    const other =
      form && (part === 'rules' ? { timeZone: form.timeZone } : { ...form, timeZone: answer.rules.timeZone });
    take(answer);
    if (other) setForm({ ...answer.rules, ...other });
    if (part === 'zone') rememberReportZone(answer.rules.timeZone);
    toast.success(done);
  }

  if (!view || !form) return null;
  const set = <K extends keyof Rules>(k: K, v: Rules[K]) => setForm({ ...form, [k]: v });
  const changed = (
    [
      'attributionModel',
      'attributionWindowDays',
      'promoCodeBeatsClick',
      'duplicateClickMinutes',
      'referralParam',
    ] as const
  ).filter((k) => form[k] !== view.rules[k]);
  const example = (() => {
    const u = new URL(view.landingUrl);
    u.searchParams.set(form.referralParam.trim() || 'fbp_ref', 'PARTNER-CODE');
    return u.toString();
  })();
  const older = view.rules.oldReferralParams;
  const now = (zone: string) =>
    new Date().toLocaleString('en-GB', {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle className="flex items-center gap-2">
              <MousePointerClick className="h-5 w-5" />
              Who a sale belongs to
            </CardTitle>
            <CardDescription>
              For traders who sign up from now on. A trader who already has a partner keeps them. Links follow
              a change within a minute, your website within an hour.
            </CardDescription>
          </div>
          {canManage && (
            <Button
              disabled={!changed.length || busy !== null}
              onClick={() =>
                save(
                  'rules',
                  Object.fromEntries(changed.map((k) => [k, form[k]])),
                  'Attribution settings saved',
                )
              }
            >
              {busy === 'rules' ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Save changes
            </Button>
          )}
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-2">
          <div className="grid content-start gap-2">
            <Label htmlFor="rule-model">When several partners sent the same visitor</Label>
            <select
              id="rule-model"
              className={selectClass}
              value={form.attributionModel}
              disabled={!canManage}
              onChange={(e) => set('attributionModel', e.target.value as Rules['attributionModel'])}
            >
              <option value="LAST_CLICK">The last click counts</option>
              <option value="FIRST_CLICK">The first click counts</option>
            </select>
            <p className="text-xs text-muted-foreground">
              {form.attributionModel === 'LAST_CLICK'
                ? 'A click on another partner’s link takes the visitor over.'
                : 'The first partner keeps the visitor until the window below ends.'}
            </p>
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor="rule-window">A click counts for (days)</Label>
            <Input
              id="rule-window"
              type="number"
              min={1}
              max={365}
              value={Number.isNaN(form.attributionWindowDays) ? '' : form.attributionWindowDays}
              disabled={!canManage}
              onChange={(e) => set('attributionWindowDays', e.target.valueAsNumber)}
            />
            <p className="text-xs text-muted-foreground">
              Someone who signs up later than this after the click has no partner. 1 to 365 days.
            </p>
          </div>
          <div className="flex items-start justify-between gap-4 rounded-md border p-3">
            <div>
              <Label htmlFor="rule-code">A promo code beats a click</Label>
              <p className="text-xs text-muted-foreground">
                {form.promoCodeBeatsClick
                  ? 'A buyer who uses one partner’s code after clicking another’s link belongs to the code’s partner.'
                  : 'A buyer who clicked a partner’s link stays theirs, whatever code they use.'}
              </p>
            </div>
            <Switch
              id="rule-code"
              checked={form.promoCodeBeatsClick}
              disabled={!canManage}
              onCheckedChange={(v) => set('promoCodeBeatsClick', v)}
            />
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor="rule-repeat">Repeat clicks within (minutes) count once</Label>
            <Input
              id="rule-repeat"
              type="number"
              min={0}
              max={1440}
              value={Number.isNaN(form.duplicateClickMinutes) ? '' : form.duplicateClickMinutes}
              disabled={!canManage}
              onChange={(e) => set('duplicateClickMinutes', e.target.valueAsNumber)}
            />
            <p className="text-xs text-muted-foreground">
              Same visitor, same partner: only the first is a unique click (what cost-per-click plans pay).
            </p>
          </div>
          <div className="grid gap-2 md:col-span-2">
            <Label htmlFor="rule-param">Name of the partner code in direct links</Label>
            <Input
              id="rule-param"
              className="max-w-60 font-mono"
              maxLength={20}
              value={form.referralParam}
              disabled={!canManage}
              onChange={(e) => set('referralParam', e.target.value.toLowerCase())}
            />
            <p className="break-all text-xs text-muted-foreground">
              Partners’ direct links look like <span className="font-mono">{example}</span>. Links already
              shared keep working{older.length ? ` (also ${older.map((p) => `?${p}=`).join(', ')})` : ''}.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-5 w-5" />
              Report days
            </CardTitle>
            <CardDescription>
              Dashboards, reports and earnings by month start each day at midnight in this time zone. Payment
              cycles, tiers and caps always run on UTC days.
            </CardDescription>
          </div>
          {canManage && (
            <Button
              disabled={form.timeZone === view.rules.timeZone || busy !== null}
              onClick={() =>
                save('zone', { timeZone: form.timeZone }, `Reports now use ${zoneName(form.timeZone)} days`)
              }
            >
              {busy === 'zone' ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Save time zone
            </Button>
          )}
        </CardHeader>
        <CardContent className="grid gap-2">
          <Label htmlFor="rule-zone">Time zone</Label>
          <select
            id="rule-zone"
            className={`${selectClass} max-w-80`}
            value={form.timeZone}
            disabled={!canManage}
            onChange={(e) => set('timeZone', e.target.value)}
          >
            {(zones.includes(form.timeZone) ? zones : [form.timeZone, ...zones]).map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground" role="status">
            {view.rebuilding
              ? 'The report totals are being counted again in this time zone. Until that is done, pages show the old days.'
              : `It is now ${now(form.timeZone)} there. After a change the totals of every past day are counted again; banner views stay on the day they were counted.`}
          </p>
        </CardContent>
      </Card>
    </>
  );
}
