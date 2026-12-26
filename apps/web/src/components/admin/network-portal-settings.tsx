'use client';

/**
 * The brand's choices for advertiser accounts (NET-1, NET-6): what advertisers see of each result
 * in their portal, and how advertiser invoices are numbered, when they are due and what they say.
 * Our values are examples; every one is editable and audited.
 */
import { advertiserInvoiceNumber } from '@fb/shared/offers';
import { Save } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/components/admin/network-shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

export interface AdvertiserSees {
  partner: 'none' | 'code' | 'name';
  country: boolean;
  refused: boolean;
  caps: boolean;
  trader: boolean;
}
export interface AdvertiserInvoiceSettings {
  prefix: string;
  startAt: number;
  termsDays: number;
  notes: string;
  footer: string;
}

const FLAGS: { key: Exclude<keyof AdvertiserSees, 'partner'>; label: string }[] = [
  { key: 'country', label: 'The trader’s country' },
  { key: 'trader', label: 'The trader’s id (as the advertiser sent it)' },
  { key: 'refused', label: 'Results not charged (over a cap, refused) and why' },
  { key: 'caps', label: 'The offers’ caps and how much is used' },
];

export function AdvertiserPortalSettings({
  sees: initialSees,
  invoices: initialInvoices,
  canManage,
  onSaved,
}: {
  sees: AdvertiserSees;
  invoices: AdvertiserInvoiceSettings;
  canManage: boolean;
  onSaved: () => void;
}) {
  const [sees, setSees] = useState(initialSees);
  const [inv, setInv] = useState(initialInvoices);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api('/api/admin/network/portal-settings', {
        method: 'PUT',
        json: { advertiserSees: sees, invoiceSettings: inv },
      });
      toast.success('Advertiser settings saved');
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Advertiser accounts and invoices</CardTitle>
        <CardDescription>
          What advertisers see in their own portal, and how their invoices are numbered, when they are due and
          what they say. Advertisers never see what partners are paid or the margin.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <p className="text-sm font-medium">What advertisers see of each result</p>
          <div className="grid max-w-sm gap-1">
            <Label>Which partner brought it</Label>
            <Select
              value={sees.partner}
              onValueChange={(v) => setSees({ ...sees, partner: v as AdvertiserSees['partner'] })}
              disabled={!canManage}
            >
              <SelectTrigger aria-label="Which partner brought it">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nothing</SelectItem>
                <SelectItem value="code">The partner’s code</SelectItem>
                <SelectItem value="name">The partner’s name</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {FLAGS.map((f) => (
            <div key={f.key} className="flex items-center justify-between gap-3">
              <Label htmlFor={`sees-${f.key}`}>{f.label}</Label>
              <Switch
                id={`sees-${f.key}`}
                checked={sees[f.key]}
                onCheckedChange={(v) => setSees({ ...sees, [f.key]: v })}
                disabled={!canManage}
              />
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <p className="text-sm font-medium">Advertiser invoices</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1">
              <Label htmlFor="inv-prefix">Number prefix</Label>
              <Input
                id="inv-prefix"
                maxLength={12}
                value={inv.prefix}
                onChange={(e) => setInv({ ...inv, prefix: e.target.value })}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="inv-start">First number of a year</Label>
              <Input
                id="inv-start"
                type="number"
                min={1}
                value={inv.startAt}
                onChange={(e) => setInv({ ...inv, startAt: Number(e.target.value) })}
                disabled={!canManage}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="inv-terms">Due after (days)</Label>
              <Input
                id="inv-terms"
                type="number"
                min={0}
                value={inv.termsDays}
                onChange={(e) => setInv({ ...inv, termsDays: Number(e.target.value) })}
                disabled={!canManage}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            The next invoice this year is numbered like{' '}
            <span className="font-mono" data-testid="invoice-number-example">
              {advertiserInvoiceNumber(
                inv.prefix || 'ADV',
                new Date().getUTCFullYear(),
                Math.max(1, inv.startAt || 1),
              )}
            </span>{' '}
            (or the one after the last issued). Numbers never skip.
          </p>
          <div className="grid gap-1">
            <Label htmlFor="inv-notes">Text under the lines</Label>
            <Textarea
              id="inv-notes"
              rows={2}
              maxLength={2000}
              value={inv.notes}
              onChange={(e) => setInv({ ...inv, notes: e.target.value })}
              disabled={!canManage}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="inv-footer">Footer (payment details, for example)</Label>
            <Textarea
              id="inv-footer"
              rows={2}
              maxLength={2000}
              value={inv.footer}
              onChange={(e) => setInv({ ...inv, footer: e.target.value })}
              disabled={!canManage}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            The issuer details (company name, address, registration and tax numbers) come from Payouts →
            Settings, as on partner invoices.
          </p>
        </div>
        {canManage && (
          <Button onClick={save} disabled={busy} data-testid="save-advertiser-settings">
            <Save className="mr-2 h-4 w-4" />
            Save advertiser settings
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
