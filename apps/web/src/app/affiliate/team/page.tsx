'use client';

/**
 * The partner's team (PRT-13): people who work on this account with their own sign-in. The owner
 * chooses what each may use and which campaigns; money, payout methods, the account settings and
 * the team stay with the owner.
 */
import { msg } from '@fb/i18n';
import { CAMPAIGN_LIMITED as LIMITED } from '@fb/shared/permissions';
import { Loader2, Mail, Pencil, Trash2, UserPlus, UserX } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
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
import { Skeleton } from '@/components/ui/skeleton';

interface Member {
  id: string;
  permissions: string[];
  allCampaigns: boolean;
  campaignIds: string[];
  createdAt: string;
  invitePending: boolean;
  user: { id: string; name: string; email: string; status: string; lastLogin: string | null };
}

interface TeamData {
  members: Member[];
  campaigns: { id: string; key: string; name: string }[];
  permissions: { key: string; label: string }[];
  max: number;
}

interface Draft {
  id: string | null;
  name: string;
  email: string;
  permissions: string[];
  allCampaigns: boolean;
  campaignIds: string[];
}

/** What a member limited to some campaigns can still use (the server enforces the same). */
const CAMPAIGN_LIMITED: readonly string[] = LIMITED;

const SHORT: Record<string, string> = {
  'portal.dashboard.view': msg('Dashboard'),
  'portal.links.manage': msg('Links & campaigns'),
  'portal.creatives.view': msg('Creatives'),
  'portal.reports.view': msg('Reports'),
  'portal.traders.view': msg('Traders'),
  'portal.commissions.view': msg('Commissions'),
  'portal.payouts.view': msg('Payouts (view only)'),
  'portal.promo.view': msg('Promo codes'),
  'portal.promo.request': msg('Ask for promo codes'),
  'portal.postbacks.manage': msg('Postbacks'),
  'portal.subs.manage': msg('Sub-affiliates'),
};

function toggle(list: string[], value: string, on: boolean) {
  return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
}

export default function TeamPage() {
  const tr = useT();
  const [data, setData] = useState<TeamData | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/affiliate/team');
    const body = await res.json().catch(() => ({}));
    if (res.ok) setData(body);
    else toast.error(tr(body.error) || tr('Could not load your team'));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  function newMember() {
    setDraft({
      id: null,
      name: '',
      email: '',
      permissions: [
        'portal.dashboard.view',
        'portal.links.manage',
        'portal.creatives.view',
        'portal.reports.view',
      ],
      allCampaigns: true,
      campaignIds: [],
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBusy('save');
    const body = {
      permissions: draft.permissions,
      allCampaigns: draft.allCampaigns,
      campaignIds: draft.allCampaigns ? [] : draft.campaignIds,
      ...(draft.id ? {} : { name: draft.name, email: draft.email }),
    };
    const res = await fetch(draft.id ? `/api/affiliate/team/${draft.id}` : '/api/affiliate/team', {
      method: draft.id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(tr(out.error) || tr('Could not save'));
    if (out.warning) toast.warning(out.warning);
    else toast.success(draft.id ? tr('Saved') : tr('Invitation sent to {email}', { email: draft.email }));
    setDraft(null);
    await load();
  }

  async function change(m: Member, body: Record<string, unknown>, done: string) {
    setBusy(m.id);
    const res = await fetch(`/api/affiliate/team/${m.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(tr(out.error) || tr('Could not save'));
    toast.success(done);
    await load();
  }

  async function remove(m: Member) {
    if (
      !window.confirm(tr('Remove {name} from your team? They are signed out at once.', { name: m.user.name }))
    )
      return;
    setBusy(m.id);
    const res = await fetch(`/api/affiliate/team/${m.id}`, { method: 'DELETE' });
    const out = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(tr(out.error) || tr('Could not remove'));
    toast.success(tr('Removed from your team'));
    await load();
  }

  const offered =
    data?.permissions.filter((p) => draft?.allCampaigns || CAMPAIGN_LIMITED.includes(p.key)) ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{tr('Team')}</h1>
          <p className="text-sm text-muted-foreground">
            {tr(
              'Let people work on your account with their own sign-in. You choose what each can use. Payments, payout methods, your settings and the team itself stay with you.',
            )}
          </p>
        </div>
        <Button onClick={newMember} disabled={!data || data.members.length >= data.max}>
          <UserPlus className="mr-2 h-4 w-4" /> {tr('Add team member')}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{tr('Members')}</CardTitle>
          <CardDescription>
            {data
              ? tr('{members} of up to {max}', { members: data.members.length, max: data.max })
              : tr('Loading')}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {!data && <Skeleton className="h-16 w-full" />}
          {data?.members.length === 0 && (
            <p className="text-sm text-muted-foreground">{tr('No team members yet.')}</p>
          )}
          {data?.members.map((m) => (
            <div key={m.id} className="min-w-0 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{m.user.name}</span>
                {m.invitePending ? (
                  <Badge variant="outline">{tr('Invited')}</Badge>
                ) : m.user.status === 'ACTIVE' ? (
                  <Badge variant="secondary">{tr('Active')}</Badge>
                ) : (
                  <Badge variant="destructive">{tr('Suspended')}</Badge>
                )}
              </div>
              <div className="break-all text-xs text-muted-foreground">{m.user.email}</div>
              <div className="mt-1 break-words text-xs text-muted-foreground">
                {m.permissions.map((p) => SHORT[p] ?? p).join(', ') || tr('Nothing yet')} ·{' '}
                {m.allCampaigns
                  ? tr('all campaigns')
                  : data.campaigns
                      .filter((c) => m.campaignIds.includes(c.id))
                      .map((c) => c.name)
                      .join(', ') || tr('no campaigns')}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy === m.id}
                  onClick={() =>
                    setDraft({
                      id: m.id,
                      name: m.user.name,
                      email: m.user.email,
                      permissions: m.permissions,
                      allCampaigns: m.allCampaigns,
                      campaignIds: m.campaignIds,
                    })
                  }
                >
                  <Pencil className="mr-1 h-3.5 w-3.5" /> {tr('Access')}
                </Button>
                {m.invitePending && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === m.id}
                    onClick={() => change(m, { resendInvite: true }, tr('Invitation sent again'))}
                  >
                    <Mail className="mr-1 h-3.5 w-3.5" /> {tr('Send invitation again')}
                  </Button>
                )}
                {m.user.status === 'ACTIVE' ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === m.id}
                    onClick={() => change(m, { status: 'SUSPENDED' }, tr('Suspended and signed out'))}
                  >
                    <UserX className="mr-1 h-3.5 w-3.5" /> {tr('Suspend')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === m.id}
                    onClick={() => change(m, { status: 'ACTIVE' }, tr('Reactivated'))}
                  >
                    {tr('Reactivate')}
                  </Button>
                )}
                <Button size="sm" variant="outline" disabled={busy === m.id} onClick={() => remove(m)}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" /> {tr('Remove')}
                </Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {draft && data && (
            <form onSubmit={save}>
              <DialogHeader>
                <DialogTitle>
                  {draft.id ? tr('What {name} can use', { name: draft.name }) : tr('Add a team member')}
                </DialogTitle>
                <DialogDescription>
                  {draft.id
                    ? tr('Changes apply at their next page load.')
                    : tr(
                        'They get an email to choose their own password. The email says how long its link works.',
                      )}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                {!draft.id && (
                  <>
                    <div className="grid gap-1.5">
                      <Label htmlFor="member-name">{tr('Name')}</Label>
                      <Input
                        id="member-name"
                        required
                        maxLength={120}
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="member-email">{tr('Email')}</Label>
                      <Input
                        id="member-email"
                        type="email"
                        required
                        value={draft.email}
                        onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                      />
                    </div>
                  </>
                )}
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{tr('Campaigns')}</legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="campaign-scope"
                      checked={draft.allCampaigns}
                      onChange={() => setDraft({ ...draft, allCampaigns: true })}
                    />
                    {tr('All campaigns')}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="campaign-scope"
                      checked={!draft.allCampaigns}
                      disabled={data.campaigns.length === 0}
                      onChange={() =>
                        setDraft({
                          ...draft,
                          allCampaigns: false,
                          permissions: draft.permissions.filter((p) => CAMPAIGN_LIMITED.includes(p)),
                        })
                      }
                    />
                    {tr('Only some campaigns')}
                  </label>
                  {!draft.allCampaigns && (
                    <div className="ml-6 grid gap-1.5">
                      {data.campaigns.map((c) => (
                        <label key={c.id} className="flex min-w-0 items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={draft.campaignIds.includes(c.id)}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                campaignIds: toggle(draft.campaignIds, c.id, e.target.checked),
                              })
                            }
                          />
                          <span className="min-w-0 break-words">
                            {c.name} <code className="text-xs text-muted-foreground">{c.key}</code>
                          </span>
                        </label>
                      ))}
                      <p className="text-xs text-muted-foreground">
                        {tr(
                          'Limited to some campaigns, a member can use links, creatives and reports for those campaigns only.',
                        )}
                      </p>
                    </div>
                  )}
                </fieldset>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{tr('They can use')}</legend>
                  {offered.map((p) => (
                    <label key={p.key} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={draft.permissions.includes(p.key)}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            permissions: toggle(draft.permissions, p.key, e.target.checked),
                          })
                        }
                      />
                      <span className="min-w-0 break-words">
                        <span className="font-medium">{tr(SHORT[p.key]) || p.key}</span>{' '}
                        <span className="text-muted-foreground">{tr(p.label)}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                  {tr('Cancel')}
                </Button>
                <Button type="submit" disabled={busy === 'save'}>
                  {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {draft.id ? tr('Save') : tr('Send invitation')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
