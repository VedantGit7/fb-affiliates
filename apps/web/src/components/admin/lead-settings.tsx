'use client';

/**
 * The brand's lead settings (LEAD-1): the fields of a lead and which are required, the statuses
 * advertisers report, the consent wording visitors agree to (each change is a new version), and how
 * long names, emails and phones are kept. Our values are examples.
 */
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

type Texts = Record<string, string>;
interface LeadField {
  key: string;
  label: Texts;
  type: string;
  required: boolean;
  options?: string[];
}
interface LeadStatus {
  key: string;
  label: Texts;
  kind: string;
}
interface Settings {
  fields: LeadField[];
  statuses: LeadStatus[];
  retentionDays: number;
  consentMaxAgeHours: number;
  consent: { version: number; texts: Texts } | null;
  consentVersions: number;
}

const TYPES: Record<string, string> = {
  text: 'Text',
  select: 'One of a list',
  number: 'Number',
  date: 'Date',
  email: 'Email',
  phone: 'Phone',
  country: 'Country',
};
const SYSTEM = new Set(['email', 'phone', 'country']);
const KINDS: Record<string, string> = {
  open: 'Still open',
  accepted: 'Taken by the advertiser',
  rejected: 'Turned down',
  converted: 'A sale',
};

/** A control with its caption, shown while the row is stacked (a header row names the columns when wide) */
function Cell({
  caption,
  className,
  children,
}: {
  caption: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`min-w-0 space-y-1 ${className ?? ''}`}>
      <span className="block text-xs text-muted-foreground @3xl:hidden">{caption}</span>
      {children}
    </div>
  );
}

export function LeadSettingsCard({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<Settings | null>(null);
  const [consent, setConsent] = useState<Texts>({ en: '', es: '' });
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    try {
      const d = await api<Settings>('/api/admin/leads/settings');
      setS(d);
      setConsent({ en: d.consent?.texts.en ?? '', es: d.consent?.texts.es ?? '' });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!s) return <Skeleton className="h-64 w-full" />;

  const setField = (i: number, f: Partial<LeadField>) =>
    setS({ ...s, fields: s.fields.map((x, j) => (j === i ? { ...x, ...f } : x)) });
  const setStatus = (i: number, f: Partial<LeadStatus>) =>
    setS({ ...s, statuses: s.statuses.map((x, j) => (j === i ? { ...x, ...f } : x)) });

  async function save() {
    if (!s) return;
    setSaving(true);
    try {
      const d = await api<Settings>('/api/admin/leads/settings', {
        method: 'PUT',
        json: {
          fields: s.fields.map((f) => ({
            key: f.key,
            label: f.label,
            type: f.type,
            required: f.required,
            ...(f.type === 'select' && { options: f.options ?? [] }),
          })),
          statuses: s.statuses,
          retentionDays: s.retentionDays,
          consentMaxAgeHours: s.consentMaxAgeHours,
          consent,
        },
      });
      setS(d);
      toast.success('Lead settings saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card data-testid="lead-settings">
      <CardHeader>
        <CardTitle>Leads</CardTitle>
        <CardDescription>
          What a lead has, what advertisers may call it, what visitors agree to and how long their details are
          kept. Each offer chooses its own countries, phone rules, caps and forwarding on its page.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container space-y-6">
        <section className="space-y-2">
          <h3 className="font-medium">Fields of a lead</h3>
          <p className="text-sm text-muted-foreground">
            Email, phone and country are always there (the rules use them); whether they must be sent can
            change.
          </p>
          <div className="space-y-2">
            <div className="hidden gap-2 px-2 text-xs text-muted-foreground @3xl:grid @3xl:grid-cols-[8rem_1fr_1fr_9rem_auto_auto]">
              <span>Key</span>
              <span>Name</span>
              <span>Name in Spanish</span>
              <span>Type</span>
            </div>
            {s.fields.map((f, i) => (
              <div
                key={`${i}-${f.key}`}
                className="grid grid-cols-2 items-end gap-2 rounded-md border p-2 @3xl:grid-cols-[8rem_1fr_1fr_9rem_auto_auto] @3xl:items-center"
                data-testid="lead-field-row"
              >
                <Cell caption="Key" className="order-1">
                  <Input
                    aria-label={`Field ${i + 1} key`}
                    value={f.key}
                    disabled={!canManage || SYSTEM.has(f.key)}
                    onChange={(e) => setField(i, { key: e.target.value })}
                  />
                </Cell>
                <Cell caption="Name" className="order-3 @3xl:order-2">
                  <Input
                    aria-label={`Field ${i + 1} name (English)`}
                    value={f.label.en ?? ''}
                    disabled={!canManage}
                    onChange={(e) => setField(i, { label: { ...f.label, en: e.target.value } })}
                  />
                </Cell>
                <Cell caption="Name in Spanish" className="order-4 @3xl:order-3">
                  <Input
                    aria-label={`Field ${i + 1} name (Español)`}
                    placeholder="Español"
                    value={f.label.es ?? ''}
                    disabled={!canManage}
                    onChange={(e) => setField(i, { label: { ...f.label, es: e.target.value } })}
                  />
                </Cell>
                <Cell caption="Type" className="order-2 @3xl:order-4">
                  <Select
                    value={f.type}
                    disabled={!canManage || SYSTEM.has(f.key)}
                    onValueChange={(v) =>
                      setField(i, { type: v, ...(v === 'select' && !f.options && { options: [] }) })
                    }
                  >
                    <SelectTrigger aria-label={`Field ${i + 1} type`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TYPES)
                        .filter(([k]) => SYSTEM.has(f.key) || !SYSTEM.has(k))
                        .map(([k, l]) => (
                          <SelectItem key={k} value={k}>
                            {l}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </Cell>
                <div className="order-5 flex items-center gap-2">
                  <Switch
                    id={`lf-req-${i}`}
                    checked={f.required}
                    disabled={!canManage}
                    onCheckedChange={(v) => setField(i, { required: v })}
                  />
                  <Label htmlFor={`lf-req-${i}`}>Required</Label>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="order-6 justify-self-end"
                  aria-label={`Remove field ${f.key}`}
                  disabled={!canManage || SYSTEM.has(f.key)}
                  onClick={() => setS({ ...s, fields: s.fields.filter((_, j) => j !== i) })}
                >
                  <Trash2 className="size-4" />
                </Button>
                {f.type === 'select' && (
                  <Input
                    className="order-7 col-span-2 @3xl:col-span-6"
                    aria-label={`Field ${i + 1} choices`}
                    placeholder="Choices, separated by commas"
                    value={(f.options ?? []).join(', ')}
                    disabled={!canManage}
                    onChange={(e) =>
                      setField(i, {
                        options: e.target.value
                          .split(',')
                          .map((x) => x.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                )}
              </div>
            ))}
          </div>
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setS({
                  ...s,
                  fields: [
                    ...s.fields,
                    { key: `field_${s.fields.length + 1}`, label: { en: '' }, type: 'text', required: false },
                  ],
                })
              }
            >
              <Plus className="mr-1 size-4" /> Add field
            </Button>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="font-medium">Statuses advertisers report</h3>
          <p className="text-sm text-muted-foreground">
            Each offer maps the advertiser’s own words to these. What each means counts in the lead reports.
          </p>
          <div className="hidden gap-2 text-xs text-muted-foreground @3xl:grid @3xl:grid-cols-[8rem_1fr_1fr_12rem_auto]">
            <span>Key</span>
            <span>Name</span>
            <span>Name in Spanish</span>
            <span>What it means</span>
          </div>
          {s.statuses.map((st, i) => (
            <div
              key={`${i}-${st.key}`}
              className="grid grid-cols-2 items-end gap-2 rounded-md border p-2 @3xl:grid-cols-[8rem_1fr_1fr_12rem_auto] @3xl:items-center @3xl:border-0 @3xl:p-0"
              data-testid="lead-status-row"
            >
              <Cell caption="Key" className="order-1">
                <Input
                  aria-label={`Status ${i + 1} key`}
                  value={st.key}
                  disabled={!canManage}
                  onChange={(e) => setStatus(i, { key: e.target.value })}
                />
              </Cell>
              <Cell caption="Name" className="order-3 @3xl:order-2">
                <Input
                  aria-label={`Status ${i + 1} name (English)`}
                  value={st.label.en ?? ''}
                  disabled={!canManage}
                  onChange={(e) => setStatus(i, { label: { ...st.label, en: e.target.value } })}
                />
              </Cell>
              <Cell caption="Name in Spanish" className="order-4 @3xl:order-3">
                <Input
                  aria-label={`Status ${i + 1} name (Español)`}
                  placeholder="Español"
                  value={st.label.es ?? ''}
                  disabled={!canManage}
                  onChange={(e) => setStatus(i, { label: { ...st.label, es: e.target.value } })}
                />
              </Cell>
              <Cell caption="What it means" className="order-2 @3xl:order-4">
                <Select
                  value={st.kind}
                  disabled={!canManage}
                  onValueChange={(v) => setStatus(i, { kind: v })}
                >
                  <SelectTrigger aria-label={`Status ${i + 1} meaning`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(KINDS).map(([k, l]) => (
                      <SelectItem key={k} value={k}>
                        {l}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Cell>
              <Button
                variant="ghost"
                size="icon"
                className="order-5 col-span-2 justify-self-end @3xl:col-span-1"
                aria-label={`Remove status ${st.key}`}
                disabled={!canManage || s.statuses.length < 2}
                onClick={() => setS({ ...s, statuses: s.statuses.filter((_, j) => j !== i) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setS({
                  ...s,
                  statuses: [
                    ...s.statuses,
                    { key: `status_${s.statuses.length + 1}`, label: { en: '' }, kind: 'open' },
                  ],
                })
              }
            >
              <Plus className="mr-1 size-4" /> Add status
            </Button>
          )}
        </section>

        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">Consent wording</h3>
            {s.consent ? (
              <Badge variant="secondary" data-testid="consent-version">
                Version {s.consent.version}
              </Badge>
            ) : (
              <Badge variant="destructive">None yet: offers cannot take leads</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            What visitors agree to on the partner’s form. Partners send its version and the time with each
            lead. A change makes a new version; leads keep the wording they agreed to.
          </p>
          <div className="grid gap-3 @lg:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="consent-en">Consent wording (English)</Label>
              <Textarea
                id="consent-en"
                rows={4}
                value={consent.en ?? ''}
                disabled={!canManage}
                onChange={(e) => setConsent({ ...consent, en: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="consent-es">Consent wording (Español)</Label>
              <Textarea
                id="consent-es"
                rows={4}
                value={consent.es ?? ''}
                disabled={!canManage}
                onChange={(e) => setConsent({ ...consent, es: e.target.value })}
              />
            </div>
          </div>
        </section>

        <section className="grid gap-3 @lg:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="lead-retention">Keep names, emails and phones for (days)</Label>
            <Input
              id="lead-retention"
              type="number"
              min={1}
              value={s.retentionDays}
              disabled={!canManage}
              onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })}
            />
            <p className="text-xs text-muted-foreground">
              Then they are erased; the lead stays, without them, for the reports.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="lead-consent-age">Consent no older than (hours)</Label>
            <Input
              id="lead-consent-age"
              type="number"
              min={1}
              value={s.consentMaxAgeHours}
              disabled={!canManage}
              onChange={(e) => setS({ ...s, consentMaxAgeHours: Number(e.target.value) })}
            />
          </div>
        </section>

        {canManage && (
          <Button onClick={save} disabled={saving} data-testid="save-lead-settings">
            Save lead settings
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
