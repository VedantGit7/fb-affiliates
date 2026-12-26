'use client';

/**
 * How refer a friend works day to day (SPEC RAF-1, RAF-2, BEY-15): codes and links, who approves,
 * the fraud rules, and putting the widget on the website. Changes count at once.
 */
import {
  codeFrom,
  codePatternError,
  FRIEND_FRAUD_RULES,
  type FriendFraud,
  type FriendFraudRuleDefinition,
  type FriendSettings,
} from '@fb/shared/friends';
import { KeyRound, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorText, type Program, SaveButton, Toggle, useSave } from '@/components/admin/friends-shared';
import { Pick } from '@/components/admin/loyalty-form';
import { api, NumberField, when } from '@/components/admin/loyalty-shared';
import { Snippet } from '@/components/admin/tracking-setup-card';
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
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  program: Program;
  onSaved: (p: Program) => void;
  canManage: boolean;
}

/** Looks random enough for an example, and stays the same while somebody types */
function exampleCode(pattern: string): string {
  let n = 7;
  return codeFrom(pattern, (max) => {
    n = (n * 37 + 11) % 997;
    return n % max;
  });
}

function Pattern({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const v = value.trim().toUpperCase();
  const error = codePatternError(v);
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        className="font-mono uppercase"
        maxLength={30}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className={`text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}>
        {error ?? `For example ${exampleCode(v)}. For new codes only.`}
      </p>
    </div>
  );
}

export function SettingsCard({ program: p, onSaved, canManage }: Props) {
  const [s, setS] = useState<FriendSettings>(p.settings);
  const { busy, save } = useSave((next) => {
    onSaved(next);
    setS(next.settings);
  });
  const set = (patch: Partial<FriendSettings>) => setS((x) => ({ ...x, ...patch }));
  // The websites are saved on their own card
  const { sites, traderPlatform } = p.settings;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Codes, links and approval</CardTitle>
      </CardHeader>
      <CardContent>
        <fieldset disabled={!canManage} className="min-w-0 space-y-5">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Pattern
              id="code-pattern"
              label="Pattern of a trader’s code"
              value={s.codePattern}
              onChange={(codePattern) => set({ codePattern })}
            />
            <Pattern
              id="reward-pattern"
              label="Pattern of a reward code"
              value={s.rewardCodePattern}
              onChange={(rewardCodePattern) => set({ rewardCodePattern })}
            />
            <div className="min-w-0 space-y-1">
              <Label htmlFor="landing">Where a friend’s link leads</Label>
              <Input
                id="landing"
                type="url"
                maxLength={2048}
                placeholder={p.landing.url}
                value={s.landingUrl ?? ''}
                onChange={(e) => set({ landingUrl: e.target.value || null })}
              />
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                Empty: the page partner links use. Allowed: {p.landing.hosts.join(', ') || 'none yet'}.
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="link-days">Days a friend has to sign up after opening the link</Label>
              <NumberField
                id="link-days"
                className="w-28"
                min={1}
                max={365}
                value={s.linkDays}
                onChange={(n) => set({ linkDays: n ?? Number.NaN })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label>When the waiting time is over</Label>
              <Pick
                label="When the waiting time is over"
                value={s.approval}
                options={[
                  { value: 'STAFF', label: 'Staff approve each reward' },
                  { value: 'AUTO', label: 'Approve rewards automatically' },
                ]}
                onChange={(approval) => set({ approval })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label>How challenge credit is given</Label>
              <Pick
                label="How challenge credit is given"
                value={s.creditBy}
                options={[
                  { value: 'CODE', label: 'As a code worth the amount' },
                  { value: 'WEBSITE', label: 'Your website books it (webhook)' },
                ]}
                onChange={(creditBy) => set({ creditBy })}
              />
              {s.creditBy === 'WEBSITE' && !p.websiteTold && (
                <p className="text-xs text-destructive">
                  No webhook takes “friend_reward.given” yet. Add one under{' '}
                  <Link className="underline" href="/admin/webhooks">
                    Webhooks
                  </Link>
                  .
                </p>
              )}
            </div>
          </div>
          <Toggle
            id="typed-codes"
            label="A friend can also type the trader’s code at checkout"
            help="Off: only the link counts, and the widget shows no code."
            on={s.typedCodes}
            disabled={!canManage}
            onChange={(typedCodes) => set({ typedCodes })}
          />
          {canManage && (
            <SaveButton
              busy={busy}
              disabled={JSON.stringify(s) === JSON.stringify(p.settings)}
              onClick={() => save({ part: 'settings', value: { ...s, sites, traderPlatform } })}
            >
              Save codes and links
            </SaveButton>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}

export function FriendFraudCard({ program: p, onSaved, canManage }: Props) {
  const [f, setF] = useState<FriendFraud>(p.fraud);
  const { busy, save } = useSave((next) => {
    onSaved(next);
    setF(next.fraud);
  });
  const rule = (key: string, patch: Partial<FriendFraud['rules'][number]>) =>
    setF((x) => ({ ...x, rules: x.rules.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Fraud rules</CardTitle>
        <CardDescription>
          Each rule adds points to a friend’s purchase. From the number below on, it waits under{' '}
          <Link className="underline" href="/admin/fraud?tab=friends">
            Sale review
          </Link>
          . They count for purchases from now on.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="friend-threshold">Hold a purchase from</Label>
            <NumberField
              id="friend-threshold"
              className="w-24"
              min={1}
              max={100}
              value={f.threshold}
              onChange={(n) => setF({ ...f, threshold: n ?? Number.NaN })}
            />
            <span className="text-sm text-muted-foreground">points</span>
          </div>
          <ul className="divide-y rounded-md border">
            {(FRIEND_FRAUD_RULES as readonly FriendFraudRuleDefinition[]).map((d) => {
              const r = f.rules.find((x) => x.key === d.key);
              if (!r) return null;
              return (
                <li key={d.key} className="space-y-3 p-3" data-testid={`friend-rule-${d.key}`}>
                  <div className="flex items-start gap-3">
                    <Switch
                      id={`fr-${d.key}`}
                      className="mt-0.5"
                      checked={r.enabled}
                      disabled={!canManage}
                      onCheckedChange={(enabled) => rule(d.key, { enabled })}
                    />
                    <div className="min-w-0 flex-1">
                      <Label htmlFor={`fr-${d.key}`}>{d.label}</Label>
                      <p className="text-xs text-muted-foreground">{d.help}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 pl-12">
                    <div className="space-y-1">
                      <Label htmlFor={`fr-${d.key}-points`} className="text-xs">
                        Points
                      </Label>
                      <NumberField
                        id={`fr-${d.key}-points`}
                        className="w-24"
                        min={0}
                        max={100}
                        value={r.weight}
                        onChange={(n) => rule(d.key, { weight: n ?? Number.NaN })}
                      />
                    </div>
                    {d.paramSpecs.map((x) => (
                      <div key={x.key} className="space-y-1">
                        <Label htmlFor={`fr-${d.key}-${x.key}`} className="text-xs">
                          {x.label}
                        </Label>
                        <NumberField
                          id={`fr-${d.key}-${x.key}`}
                          className="w-24"
                          min={x.min}
                          max={x.max}
                          value={r.params[x.key] ?? null}
                          onChange={(n) => rule(d.key, { params: { ...r.params, [x.key]: n ?? Number.NaN } })}
                        />
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
          {canManage && (
            <SaveButton
              busy={busy}
              disabled={JSON.stringify(f) === JSON.stringify(p.fraud)}
              onClick={() => save({ part: 'fraud', value: f })}
            >
              Save the fraud rules
            </SaveButton>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}

export function WebsiteCard({ program: p, onSaved, canManage }: Props) {
  const [sites, setSites] = useState(p.settings.sites.join('\n'));
  const [platform, setPlatform] = useState(p.settings.traderPlatform);
  const [key, setKey] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [making, setMaking] = useState(false);
  const { busy, save } = useSave((next) => {
    onSaved(next);
    setSites(next.settings.sites.join('\n'));
    setPlatform(next.settings.traderPlatform);
  });
  const list = sites
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const make = async () => {
    setMaking(true);
    try {
      const r = await api<{ key: string; program: Program }>('/api/admin/friends/actions', {
        method: 'POST',
        json: { action: 'widget_key' },
      });
      setKey(r.key);
      onSaved(r.program);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setMaking(false);
      setAsking(false);
    }
  };
  const place = `<div id="invite-a-friend"></div>
<script src="${p.apiUrl}/friends/widget.js" data-target="invite-a-friend"
        data-token="TOKEN FROM YOUR SERVER" async></script>`;
  const platformName = p.platforms.find((x) => x.key === platform)?.name ?? platform;
  const token = `// On your server, for the trader who is signed in (Node.js; any JWT library with HS256 works)
import { createHmac } from 'node:crypto';

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

export function friendToken(traderId, language) {
  const body = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({
    sub: traderId, // the trader's ID on ${platformName}
    lang: language, // e.g. "en" or "es"
    exp: Math.floor(Date.now() / 1000) + 15 * 60, // at most an hour ahead
  });
  const key = process.env.FRIENDS_WIDGET_KEY;
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url');
}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">The widget on your website</CardTitle>
        <CardDescription>
          Your website’s server signs which trader is looking. Without that signature nothing is shown, so
          nobody can open another trader’s page.
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 space-y-5">
        {!p.codesPushed && (
          <Alert>
            <TriangleAlert className="h-4 w-4" />
            <AlertTitle>No trading platform takes our codes yet</AlertTitle>
            <AlertDescription>
              Discounts and credit codes stay “Approved, to be given” until a platform that takes promo codes
              is connected under Integrations.
            </AlertDescription>
          </Alert>
        )}
        <fieldset disabled={!canManage} className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="sites">Websites that may show it, one per line</Label>
              <Textarea
                id="sites"
                rows={3}
                className="font-mono text-xs"
                placeholder="https://app.fundedbeyond.com"
                value={sites}
                onChange={(e) => setSites(e.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label>Whose trader IDs your website signs</Label>
              <Pick
                label="Whose trader IDs your website signs"
                value={platform}
                options={p.platforms.map((x) => ({ value: x.key, label: x.name }))}
                onChange={setPlatform}
              />
            </div>
          </div>
          {canManage && (
            <SaveButton
              busy={busy}
              disabled={
                list.join('\n') === p.settings.sites.join('\n') && platform === p.settings.traderPlatform
              }
              onClick={() =>
                save({ part: 'settings', value: { ...p.settings, sites: list, traderPlatform: platform } })
              }
            >
              Save the websites
            </SaveButton>
          )}
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          <div className="min-w-0 text-sm">
            <div className="font-medium">Signing key</div>
            <div className="text-xs text-muted-foreground">
              {p.widgetKey.changedAt
                ? `Made ${when(p.widgetKey.changedAt)}.`
                : 'None yet: make one and store it on your website’s server as FRIENDS_WIDGET_KEY.'}
              {p.widgetKey.oldUntil && ` The one before works until ${when(p.widgetKey.oldUntil)}.`}
            </div>
          </div>
          {canManage && (
            <Button
              variant="outline"
              disabled={making}
              onClick={() => (p.widgetKey.changedAt ? setAsking(true) : make())}
            >
              <KeyRound className="mr-2 h-4 w-4" /> {p.widgetKey.changedAt ? 'New key' : 'Make a key'}
            </Button>
          )}
        </div>
        <Snippet id="widget place" label="1. Where the widget goes on the page" code={place} />
        <Snippet id="widget token" label="2. The token, made on your server" code={token} />
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          To build a design of your own, read the same numbers as JSON from <code>{p.apiUrl}/friends/me</code>{' '}
          with the token as “Authorization: Bearer …”. A friend’s sign-up is recognised by{' '}
          <code>fbp_friend</code>, which the site script adds to your forms; pass it on with the registration
          like the click ID.
        </p>
      </CardContent>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Make a new signing key?</DialogTitle>
            <DialogDescription>
              The key in use now works for another 24 hours. Put the new one on your website’s server before
              then, or the widget stops showing.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <SaveButton busy={making} onClick={make}>
              Make a new key
            </SaveButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!key} onOpenChange={(o) => !o && setKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy the key now</DialogTitle>
            <DialogDescription>
              It is shown only this once. Keep it on your website’s server, never in the page itself.
            </DialogDescription>
          </DialogHeader>
          <Input
            readOnly
            aria-label="Signing key"
            className="font-mono text-xs"
            value={key ?? ''}
            onFocus={(e) => e.target.select()}
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() =>
                key &&
                navigator.clipboard.writeText(key).then(
                  () => toast.success('Copied'),
                  () => toast.error('Your browser did not allow copying'),
                )
              }
            >
              Copy
            </Button>
            <Button onClick={() => setKey(null)}>I have stored it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
