'use client';

/**
 * Program Settings: names, website, portal address and the company partners see; attribution, the
 * reports' time zone, editable lists and portal languages; and the site tracking setup. Commission and payout rules live in Commission plans and Payouts → Settings
 * (Refferq's own fields for them were removed in step 2.1: nothing applied them).
 */
import { ArrowRight, Save, Settings2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ListsCard } from '@/components/admin/lists-card';
import { PortalLanguagesCard } from '@/components/admin/portal-languages-card';
import { ProgramRulesCards } from '@/components/admin/program-rules-cards';
import { SetupGuideSetting } from '@/components/admin/setup-guide-card';
import { StaffMenuCard } from '@/components/admin/staff-menu-card';
import { TrackingSetupCard } from '@/components/admin/tracking-setup-card';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/hooks/useAuth';

interface ProgramSettings {
  id: string;
  productName: string;
  programName: string;
  websiteUrl: string;
  portalSubdomain: string;
  companyName: string | null;
  companyLogo: string | null;
}

const FIELDS: {
  key: keyof Omit<ProgramSettings, 'id'>;
  label: string;
  help?: string;
  placeholder?: string;
}[] = [
  { key: 'programName', label: 'Programme name', help: 'Shown to partners in the portal and emails.' },
  { key: 'productName', label: 'Product name' },
  { key: 'websiteUrl', label: 'Website', placeholder: 'https://fundedbeyond.com' },
  { key: 'portalSubdomain', label: 'Portal address', placeholder: 'affiliates.fundedbeyond.com' },
  { key: 'companyName', label: 'Company name', help: 'The legal name partners deal with.' },
  { key: 'companyLogo', label: 'Logo address', placeholder: 'https://…/logo.svg' },
];

export default function ProgramSettingsPage() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('settings.manage');
  const [settings, setSettings] = useState<ProgramSettings | null>(null);
  const [trackerUrl, setTrackerUrl] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [refParam, setRefParam] = useState('fbp_ref');

  useEffect(() => {
    fetch('/api/admin/settings')
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? 'Could not load the settings');
        setSettings(body.settings);
        setTrackerUrl(body.trackerUrl);
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);

  async function save() {
    if (!settings) return;
    setSaving(true);
    try {
      // Only the editable fields (the server refuses anything else, such as id or updatedAt)
      const fields = Object.fromEntries(FIELDS.map((f) => [f.key, settings[f.key]]));
      const res = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not save');
      setSettings(body.settings);
      toast.success('Settings saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Program Settings</h1>
        <p className="text-muted-foreground">
          The programme’s name and website, who sales belong to, report days, lists and languages.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle className="flex items-center gap-2">
              <Settings2 className="h-5 w-5" />
              General
            </CardTitle>
            <CardDescription>Amounts are always in the brand’s base currency (US dollars).</CardDescription>
          </div>
          {canManage && (
            <Button onClick={save} disabled={saving || !settings}>
              <Save className="mr-2 h-4 w-4" />
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {!settings ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {FIELDS.map((f) => (
                <div key={f.key} className="grid gap-2">
                  <Label htmlFor={f.key}>{f.label}</Label>
                  <Input
                    id={f.key}
                    value={settings[f.key] ?? ''}
                    placeholder={f.placeholder}
                    disabled={!canManage}
                    onChange={(e) => setSettings({ ...settings, [f.key]: e.target.value })}
                  />
                  {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Commission and payouts</CardTitle>
          <CardDescription>These are set where they are applied.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          <Link
            href="/admin/plans"
            className="flex items-center justify-between rounded-md border p-4 text-sm hover:bg-muted"
          >
            <span>
              <span className="font-medium">Commission plans</span>
              <span className="block text-xs text-muted-foreground">
                CPA, RevShare and hybrid rates, holds, and who each plan applies to
              </span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </Link>
          <Link
            href="/admin/payouts"
            className="flex items-center justify-between rounded-md border p-4 text-sm hover:bg-muted"
          >
            <span>
              <span className="font-medium">Payouts → Settings</span>
              <span className="block text-xs text-muted-foreground">
                Payout methods, minimums, fees and the payment cycle
              </span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </Link>
        </CardContent>
      </Card>

      <ProgramRulesCards canManage={canManage} onRules={(r) => setRefParam(r.referralParam)} />

      <ListsCard canManage={canManage} />

      <PortalLanguagesCard canManage={canManage} />

      <StaffMenuCard canManage={canManage} />

      <SetupGuideSetting canManage={canManage} />

      {settings && (
        <TrackingSetupCard websiteUrl={settings.websiteUrl} refParam={refParam} trackerUrl={trackerUrl} />
      )}
    </div>
  );
}
