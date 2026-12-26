'use client';

/**
 * The fraud rule pack editor (FRD-2, FRD-4, BEY-10): each rule on or off, its weight in points and
 * its settings; the review thresholds per trust level, the risk bands, the extra hold days and
 * the high-risk switches. Read-only without fraud.manage.
 */
import { Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface Rule {
  key: string;
  label: string;
  help: string;
  scope: 'event' | 'partner';
  defaultWeight: number;
  paramSpecs: { key: string; label: string; min: number; max: number }[];
  hasDomains: boolean;
  enabled: boolean;
  weight: number;
  params: Record<string, number>;
  domains: string[];
}

interface Settings {
  thresholds: { NEW: number; STANDARD: number; TRUSTED: number };
  reviewAllHighRisk: boolean;
  bands: { medium: number; high: number };
  extraHoldDays: { MEDIUM: number; HIGH: number; NEW: number; TRUSTED: number };
  holdHighRiskPayments: boolean;
}

interface Data {
  canManage: boolean;
  hashing: boolean;
  settings: Settings;
  rules: Rule[];
}

/** A whole-number box that keeps what is typed (even empty) until saved */
function NumberBox({
  id,
  label,
  value,
  onChange,
  disabled,
  min,
  max,
  suffix,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
  disabled: boolean;
  min: number;
  max: number;
  suffix?: string;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <div className="flex items-center gap-1">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          className="w-24 tabular-nums"
          min={min}
          max={max}
          step={1}
          disabled={disabled}
          value={Number.isNaN(value) ? '' : value}
          onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
        />
        {suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

export function FraudRules() {
  const [data, setData] = useState<Data | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [domains, setDomains] = useState<Record<string, string>>({});
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const res = await fetch('/api/admin/fraud/rules');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
      setRules(body.rules);
      setSettings(body.settings);
      setDomains(Object.fromEntries((body.rules as Rule[]).map((r) => [r.key, r.domains.join('\n')])));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);

  if (!data || !settings) return <Skeleton className="h-64 w-full" />;
  const ro = !data.canManage;
  const setRule = (key: string, patch: Partial<Rule>) =>
    setRules((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings({ ...settings, [k]: v });

  const save = async () => {
    const numbers = [
      ...Object.values(settings.thresholds),
      ...Object.values(settings.bands),
      ...Object.values(settings.extraHoldDays),
      ...rules.flatMap((r) => [r.weight, ...r.paramSpecs.map((p) => r.params[p.key])]),
    ];
    if (numbers.some((n) => typeof n !== 'number' || !Number.isInteger(n)))
      return toast.error('Fill in every number with a whole number');
    setSaving(true);
    try {
      const res = await fetch('/api/admin/fraud/rules', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          settings,
          rules: rules.map((r) => ({
            key: r.key,
            enabled: r.enabled,
            weight: r.weight,
            params: r.params,
            domains: r.hasDomains
              ? (domains[r.key] ?? '')
                  .split(/[\s,]+/)
                  .map((d) => d.trim())
                  .filter(Boolean)
              : [],
          })),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      toast.success(body.changed ? 'Rules saved. New sales are scored with them.' : 'Nothing changed');
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const t = settings.thresholds;
  const h = settings.extraHoldDays;
  return (
    <div className="space-y-4">
      {!data.hashing && (
        <Alert>
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            IP_HASH_SECRET is not set, so the checks on IPs, devices, names, emails and payment details cannot
            run.
          </AlertDescription>
        </Alert>
      )}

      <Card data-testid="fraud-thresholds">
        <CardHeader>
          <CardTitle className="text-base">Review thresholds and holds</CardTitle>
          <CardDescription>
            A sale’s score is the points of the rules that fire on it, up to 100. At or over the threshold for
            the partner’s trust level, it waits for review and earns nothing until approved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Review a sale scoring at least</legend>
            <div className="flex flex-wrap gap-4">
              {(['NEW', 'STANDARD', 'TRUSTED'] as const).map((k) => (
                <NumberBox
                  key={k}
                  id={`threshold-${k}`}
                  label={`${k.charAt(0)}${k.slice(1).toLowerCase()} partners`}
                  value={t[k]}
                  min={1}
                  max={101}
                  disabled={ro}
                  onChange={(n) => set('thresholds', { ...t, [k]: n })}
                />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">101 means never by score.</p>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Partner risk level from their score</legend>
            <div className="flex flex-wrap gap-4">
              <NumberBox
                id="band-medium"
                label="Medium from"
                value={settings.bands.medium}
                min={1}
                max={100}
                disabled={ro}
                onChange={(n) => set('bands', { ...settings.bands, medium: n })}
              />
              <NumberBox
                id="band-high"
                label="High from"
                value={settings.bands.high}
                min={1}
                max={100}
                disabled={ro}
                onChange={(n) => set('bands', { ...settings.bands, high: n })}
              />
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Days added to the commission hold</legend>
            <div className="flex flex-wrap gap-4">
              <NumberBox
                id="hold-MEDIUM"
                label="Medium risk"
                value={h.MEDIUM}
                min={0}
                max={365}
                suffix="days"
                disabled={ro}
                onChange={(n) => set('extraHoldDays', { ...h, MEDIUM: n })}
              />
              <NumberBox
                id="hold-HIGH"
                label="High risk"
                value={h.HIGH}
                min={0}
                max={365}
                suffix="days"
                disabled={ro}
                onChange={(n) => set('extraHoldDays', { ...h, HIGH: n })}
              />
              <NumberBox
                id="hold-NEW"
                label="New partners"
                value={h.NEW}
                min={-365}
                max={365}
                suffix="days"
                disabled={ro}
                onChange={(n) => set('extraHoldDays', { ...h, NEW: n })}
              />
              <NumberBox
                id="hold-TRUSTED"
                label="Trusted partners"
                value={h.TRUSTED}
                min={-365}
                max={365}
                suffix="days"
                disabled={ro}
                onChange={(n) => set('extraHoldDays', { ...h, TRUSTED: n })}
              />
            </div>
            <p className="text-xs text-muted-foreground">A negative number takes days off (never below 0).</p>
          </fieldset>

          <div className="space-y-3">
            <div className="flex items-start gap-3">
              <Switch
                id="review-all-high"
                checked={settings.reviewAllHighRisk}
                disabled={ro}
                onCheckedChange={(v) => set('reviewAllHighRisk', v)}
              />
              <Label htmlFor="review-all-high" className="font-normal leading-snug">
                Every sale of a high-risk partner waits for review, whatever its score
              </Label>
            </div>
            <div className="flex items-start gap-3">
              <Switch
                id="hold-high-payments"
                checked={settings.holdHighRiskPayments}
                disabled={ro}
                onCheckedChange={(v) => set('holdHighRiskPayments', v)}
              />
              <Label htmlFor="hold-high-payments" className="font-normal leading-snug">
                Payments to high-risk partners go on hold instead of being approved
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Rules</CardTitle>
          <CardDescription>
            Points are added to the score when a rule fires. Partner rules look at all of a partner’s traffic
            and also make up their own risk score.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y" data-testid="fraud-rules">
            {rules.map((r) => (
              <li key={r.key} className="space-y-3 py-4 first:pt-0 last:pb-0" data-testid={`rule-${r.key}`}>
                <div className="flex items-start gap-3">
                  <Switch
                    id={`rule-${r.key}`}
                    aria-label={`${r.label}: on`}
                    checked={r.enabled}
                    disabled={ro}
                    onCheckedChange={(v) => setRule(r.key, { enabled: v })}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <Label
                      htmlFor={`rule-${r.key}`}
                      className="flex flex-wrap items-center gap-2 font-medium"
                    >
                      {r.label}
                      {r.scope === 'partner' && <Badge variant="outline">Partner rule</Badge>}
                    </Label>
                    <p className="text-xs text-muted-foreground">{r.help}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-4 pl-12">
                  <NumberBox
                    id={`weight-${r.key}`}
                    label="Points"
                    value={r.weight}
                    min={0}
                    max={100}
                    disabled={ro || !r.enabled}
                    onChange={(n) => setRule(r.key, { weight: n })}
                  />
                  {r.paramSpecs.map((p) => (
                    <NumberBox
                      key={p.key}
                      id={`param-${r.key}-${p.key}`}
                      label={p.label}
                      value={r.params[p.key] ?? Number.NaN}
                      min={p.min}
                      max={p.max}
                      disabled={ro || !r.enabled}
                      onChange={(n) => setRule(r.key, { params: { ...r.params, [p.key]: n } })}
                    />
                  ))}
                  {r.hasDomains && (
                    <div className="w-full max-w-md space-y-1">
                      <Label htmlFor={`domains-${r.key}`} className="text-xs">
                        More throwaway domains, one per line (a built-in list is always checked)
                      </Label>
                      <Textarea
                        id={`domains-${r.key}`}
                        rows={3}
                        disabled={ro || !r.enabled}
                        value={domains[r.key] ?? ''}
                        onChange={(e) => setDomains((d) => ({ ...d, [r.key]: e.target.value }))}
                      />
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {data.canManage ? (
        <div className="flex justify-end">
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save rules
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Your role can see the rules but not change them.</p>
      )}
    </div>
  );
}
