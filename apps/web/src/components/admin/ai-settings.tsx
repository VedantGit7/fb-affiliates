'use client';

/**
 * AI reports → Settings (SPEC AI-1, AI-2): every value staff may change. A higher monthly limit
 * is shown before it is saved. The number check is explained, not offered: it cannot be switched off.
 */
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { SaveButton, Toggle } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api, NumberField } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';

export interface AiSettings {
  enabled: boolean;
  provider: 'simulator' | 'anthropic';
  model: string;
  inputPriceCents: number;
  outputPriceCents: number;
  monthlyLimitCents: number;
  staffQuestions: boolean;
  partnerQuestions: boolean;
  instructions: string | null;
}
export interface AiSettingsView {
  settings: AiSettings;
  spentCents: number;
  liveAllowed: boolean;
  providers: { key: AiSettings['provider']; label: string }[];
  models: { id: string; label: string; inputCents: number; outputCents: number }[];
}

export const usd = (cents: number) =>
  `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function AiSettingsCard({
  view,
  canManage,
  onSaved,
}: {
  view: AiSettingsView;
  canManage: boolean;
  onSaved: (v: AiSettingsView) => void;
}) {
  const [s, setS] = useState<AiSettings>(view.settings);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const set = (patch: Partial<AiSettings>) => setS((x) => ({ ...x, ...patch }));
  const known = view.models.find((m) => m.id === s.model);
  const save = async () => {
    setBusy(true);
    try {
      const next = await api<AiSettingsView>('/api/admin/ai/settings', { method: 'PUT', json: s });
      onSaved(next);
      setS(next.settings);
      toast.success('AI settings saved');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  const raised = s.monthlyLimitCents > view.settings.monthlyLimitCents;
  const used = s.monthlyLimitCents > 0 ? Math.min(100, (view.spentCents / s.monthlyLimitCents) * 100) : 100;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Provider and model</CardTitle>
          <CardDescription>
            The simulator answers like a careful model from the figures it is sent, without an account or any
            cost. A real provider also needs live AI switched on for this server.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label>Provider</Label>
              <Pick
                label="Provider"
                value={s.provider}
                options={view.providers.map((p) => ({ value: p.key, label: p.label }))}
                onChange={(provider) => set({ provider })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="ai-model">Model</Label>
              <Input
                id="ai-model"
                list="ai-models"
                className="font-mono"
                value={s.model}
                disabled={!canManage}
                onChange={(e) => {
                  const m = view.models.find((x) => x.id === e.target.value.trim());
                  set({
                    model: e.target.value,
                    ...(m && { inputPriceCents: m.inputCents, outputPriceCents: m.outputCents }),
                  });
                }}
              />
              <datalist id="ai-models">
                {view.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
              <p className="text-xs text-muted-foreground">
                {known ? `${known.label}.` : 'A model id the provider knows.'} Choosing a listed model fills
                in its prices.
              </p>
            </div>
          </div>
          {s.provider === 'anthropic' && !view.liveAllowed && (
            <Alert data-testid="ai-live-off">
              <TriangleAlert className="h-4 w-4" />
              <AlertTitle>Live AI is switched off on this server</AlertTitle>
              <AlertDescription>
                Until the server has AI_ALLOW_LIVE=true and an API key, every AI request stops before anything
                is sent. Choose the simulator to try AI reports meanwhile.
              </AlertDescription>
            </Alert>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="ai-in">Price of input, $ per million tokens</Label>
              <NumberField
                id="ai-in"
                kind="money"
                value={s.inputPriceCents}
                disabled={!canManage}
                onChange={(v) => set({ inputPriceCents: v ?? 0 })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="ai-out">Price of output, $ per million tokens</Label>
              <NumberField
                id="ai-out"
                kind="money"
                value={s.outputPriceCents}
                disabled={!canManage}
                onChange={(v) => set({ outputPriceCents: v ?? 0 })}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly limit</CardTitle>
          <CardDescription>
            Each request is priced from its tokens. A request that could take the month over the limit is not
            made. The simulator costs nothing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="max-w-xs space-y-1">
            <Label htmlFor="ai-limit">Limit a month, $</Label>
            <NumberField
              id="ai-limit"
              kind="money"
              value={s.monthlyLimitCents}
              disabled={!canManage}
              onChange={(v) => set({ monthlyLimitCents: v ?? 0 })}
            />
          </div>
          <div className="space-y-1" data-testid="ai-spent">
            <Progress value={used} className="h-2" />
            <p className="text-xs text-muted-foreground">
              {usd(view.spentCents)} spent this month (UTC) of {usd(view.settings.monthlyLimitCents)}.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Who may ask, and what the AI is told</CardTitle>
          <CardDescription>
            Staff also need the permission to ask the AI; partners need to see reports. Your instructions are
            added after our fixed rules and never override them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Toggle
            id="ai-staff"
            label="Staff may ask questions"
            help="In AI reports → Ask, about the reports each person may open."
            on={s.staffQuestions}
            disabled={!canManage}
            onChange={(staffQuestions) => set({ staffQuestions })}
          />
          <Toggle
            id="ai-partners"
            label="Partners may ask questions"
            help="In the portal’s Reports, about their own results only."
            on={s.partnerQuestions}
            disabled={!canManage}
            onChange={(partnerQuestions) => set({ partnerQuestions })}
          />
          <div className="space-y-1">
            <Label htmlFor="ai-instructions">Instructions given to the AI</Label>
            <Textarea
              id="ai-instructions"
              rows={4}
              maxLength={2000}
              placeholder="For example: we call challenges “evaluations”; mention refunds when they rise."
              value={s.instructions ?? ''}
              disabled={!canManage}
              onChange={(e) => set({ instructions: e.target.value })}
            />
          </div>
          <Alert>
            <ShieldCheck className="h-4 w-4" />
            <AlertTitle>Checked before anyone sees it</AlertTitle>
            <AlertDescription>
              The AI gets totals only: no names, emails or payout details, and partners and sub-IDs as
              placeholders. Every number in its text must be in the report, and it may not name a partner the
              reader cannot see. A text that fails is kept in History as blocked and is never shown or sent.
              This check cannot be switched off.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>
      {canManage && (
        <div className="flex justify-end">
          <SaveButton busy={busy} onClick={() => (raised ? setConfirm(true) : save())}>
            Save settings
          </SaveButton>
        </div>
      )}
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Raise the monthly limit?</DialogTitle>
            <DialogDescription>
              AI requests may then cost up to {usd(s.monthlyLimitCents)} a month,{' '}
              {usd(s.monthlyLimitCents - view.settings.monthlyLimitCents)} more than now.{' '}
              {usd(view.spentCents)} is spent so far this month.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <SaveButton busy={busy} onClick={save}>
              Raise and save
            </SaveButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
