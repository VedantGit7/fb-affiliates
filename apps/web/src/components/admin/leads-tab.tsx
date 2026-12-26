'use client';

/**
 * Leads (LEAD-1, LEAD-2) for staff: every lead with its state, tries and the advertiser's status,
 * without the visitors' details. A lead's page shows each try and answer; staff who may see
 * details open them (audited), send a failed or unclear lead again, say an unclear one arrived, or
 * set its status.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { VERDICT_LABEL } from '@/components/admin/lead-distributions';
import { api } from '@/components/admin/network-shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

interface LeadRow {
  id: string;
  createdAt: string;
  offer: string | null;
  partner: string | null;
  partnerRef: string | null;
  state: string;
  refusal: string | null;
  refusalNote: string | null;
  country: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  sentAt: string | null;
  externalId: string | null;
  lastError: string | null;
  status: string | null;
  statusLabel: string | null;
  distributionId: string | null;
  targetOfferId: string | null;
  target: string | null;
  erased: boolean;
}
interface Status {
  key: string;
  label: Record<string, string>;
}
interface List {
  leads: LeadRow[];
  total: number;
  page: number;
  pageSize: number;
  byState: Record<string, number>;
  offers: { id: string; name: string }[];
  statuses: Status[];
}
interface Detail {
  lead: LeadRow;
  consentAt: string | null;
  consentVersion: number | null;
  language: string | null;
  subIds: Record<string, string>;
  tries: {
    number: number;
    outcome: string;
    code: number | null;
    ms: number | null;
    error: string | null;
    answer: string | null;
    startedAt: string;
    targetOfferId: string | null;
  }[];
  routings: Routing[];
  offerNames: Record<string, { offer: string; advertiser: string }>;
  statusChanges: {
    id: string;
    status: string;
    theirs: string | null;
    note: string | null;
    source: string;
    createdAt: string;
  }[];
  statuses: Status[];
  canSeeDetails: boolean;
  details?: { fields: Record<string, string>; consentText: string } | null;
}

interface Routing {
  outcome: string;
  routeId: string | null;
  targetOfferId: string | null;
  reason: string | null;
  plan: { verdicts: { routeId: string; targetOfferId: string; verdict: string; opensAt?: string | null }[] };
  createdAt: string;
}

export const ROUTING_LABEL: Record<string, string> = {
  chosen: 'Sent to',
  rejected: 'Turned down by',
  failed: 'Could not be sent to',
  waiting: 'Waiting: no advertiser takes it right now',
  nobody: 'No advertiser took it',
  staff: 'Changed by staff',
};

export const STATE_LABEL: Record<string, string> = {
  REFUSED: 'Refused',
  WAITING: 'Kept, not forwarded',
  QUEUED: 'Waiting to be sent',
  SENDING: 'Being sent',
  SENT: 'Sent',
  REJECTED: 'Turned down by the advertiser',
  FAILED: 'Could not be sent',
  UNCLEAR: 'Unclear: check with the advertiser',
  UNPLACED: 'No advertiser took it',
};
const STATE_TONE: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  SENT: 'default',
  REFUSED: 'outline',
  REJECTED: 'outline',
  FAILED: 'destructive',
  UNCLEAR: 'destructive',
  UNPLACED: 'destructive',
};
const when = (v: string | null) =>
  v ? new Date(v).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '—';

export function LeadsTab({ canManage }: { canManage: boolean }) {
  const [f, setF] = useState({ offer: 'all', state: 'all', partner: '', q: '' });
  const [page, setPage] = useState(0);
  const [data, setData] = useState<List | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (f.offer !== 'all') q.set('offer', f.offer);
    if (f.state !== 'all') q.set('state', f.state);
    if (f.partner.trim()) q.set('partner', f.partner.trim());
    if (f.q.trim()) q.set('q', f.q.trim());
    q.set('page', String(page));
    try {
      setData(await api<List>(`/api/admin/leads?${q}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [f, page]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Leads</CardTitle>
        <CardDescription>
          Leads partners sent to offers, and whether each reached the advertiser. No lead is sent twice: when
          we cannot tell whether the advertiser got one, it waits here as unclear until you check.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Select value={f.offer} onValueChange={(v) => (setPage(0), setF({ ...f, offer: v }))}>
            <SelectTrigger aria-label="Lead offer">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Every offer</SelectItem>
              {data?.offers.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={f.state} onValueChange={(v) => (setPage(0), setF({ ...f, state: v }))}>
            <SelectTrigger aria-label="Lead state">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Every state</SelectItem>
              {Object.entries(STATE_LABEL).map(([k, l]) => (
                <SelectItem key={k} value={k}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            aria-label="Lead partner code"
            placeholder="Partner code"
            value={f.partner}
            onChange={(e) => (setPage(0), setF({ ...f, partner: e.target.value }))}
          />
          <Input
            aria-label="Lead ID"
            placeholder="Lead ID, partner’s ID or advertiser’s ID"
            value={f.q}
            onChange={(e) => (setPage(0), setF({ ...f, q: e.target.value }))}
          />
        </div>
        {data && (
          <div className="flex flex-wrap gap-2 text-sm" data-testid="lead-counts">
            {Object.entries(data.byState).map(([k, n]) => (
              <Badge key={k} variant={STATE_TONE[k] ?? 'secondary'}>
                {STATE_LABEL[k] ?? k}: {n}
              </Badge>
            ))}
          </div>
        )}
        {!data ? (
          <Skeleton className="h-40 w-full" />
        ) : !data.leads.length ? (
          <p className="text-sm text-muted-foreground">No leads match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="leads-table">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Received</th>
                  <th className="py-2 pr-3 font-medium">Partner</th>
                  <th className="py-2 pr-3 font-medium">State</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {data.leads.map((l) => (
                  <tr key={l.id} className="border-t" data-testid="lead-row">
                    <td className="py-2 pr-3 align-top">
                      <div className="whitespace-nowrap">{when(l.createdAt)}</div>
                      <div className="text-xs text-muted-foreground">
                        {l.offer}
                        {l.target && <span data-testid="lead-target"> → {l.target}</span>}
                      </div>
                    </td>
                    <td className="py-2 pr-3 align-top">
                      <div className="font-mono text-xs">{l.partner}</div>
                      <div className="text-xs text-muted-foreground">{l.country ?? '—'}</div>
                    </td>
                    <td className="py-2 pr-3 align-top">
                      <Badge variant={STATE_TONE[l.state] ?? 'secondary'}>
                        {STATE_LABEL[l.state] ?? l.state}
                      </Badge>
                      {l.refusalNote && <div className="text-xs text-muted-foreground">{l.refusalNote}</div>}
                      <div className="text-xs text-muted-foreground">
                        {l.attempts} {l.attempts === 1 ? 'try' : 'tries'}
                        {l.statusLabel && ` · ${l.statusLabel}`}
                      </div>
                    </td>
                    <td className="py-2 text-right align-top">
                      <Button variant="outline" size="sm" onClick={() => setOpen(l.id)}>
                        Open
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > data.pageSize && (
          <div className="flex items-center gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Newer
            </Button>
            <span>
              {page * data.pageSize + 1}–{Math.min(data.total, (page + 1) * data.pageSize)} of {data.total}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={(page + 1) * data.pageSize >= data.total}
              onClick={() => setPage(page + 1)}
            >
              Older
            </Button>
          </div>
        )}
      </CardContent>
      {open && <LeadDialog id={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={load} />}
    </Card>
  );
}

function LeadDialog({
  id,
  canManage,
  onClose,
  onChanged,
}: {
  id: string;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [externalId, setExternalId] = useState('');
  const [status, setStatus] = useState('');
  const load = useCallback(
    async (details = false) => {
      try {
        setD(await api<Detail>(`/api/admin/leads/${id}${details ? '?details=1' : ''}`));
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function act(json: unknown, done: string) {
    try {
      await api(`/api/admin/leads/${id}`, { method: 'POST', json });
      toast.success(done);
      await load(!!d?.details);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  const l = d?.lead;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Lead</DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{id}</DialogDescription>
        </DialogHeader>
        {!d || !l ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="space-y-4 text-sm" data-testid="lead-detail">
            <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">State</dt>
              <dd data-testid="lead-state">{STATE_LABEL[l.state] ?? l.state}</dd>
              {l.lastError && (
                <>
                  <dt className="text-muted-foreground">Last problem</dt>
                  <dd>{l.lastError}</dd>
                </>
              )}
              {l.refusalNote && (
                <>
                  <dt className="text-muted-foreground">Refused because</dt>
                  <dd>{l.refusalNote}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Offer, partner</dt>
              <dd>
                {l.offer} · <span className="font-mono">{l.partner}</span>
                {l.partnerRef && <span className="text-muted-foreground"> (their ID {l.partnerRef})</span>}
              </dd>
              {l.distributionId && (
                <>
                  <dt className="text-muted-foreground">Sent on to</dt>
                  <dd data-testid="lead-sent-to">
                    {l.targetOfferId
                      ? `${d.offerNames[l.targetOfferId]?.offer ?? l.target} (${d.offerNames[l.targetOfferId]?.advertiser ?? ''})`
                      : 'Not chosen yet'}
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">Advertiser’s ID</dt>
              <dd className="font-mono">{l.externalId ?? '—'}</dd>
              <dt className="text-muted-foreground">Consent</dt>
              <dd>{d.consentAt ? `${when(d.consentAt)}, wording version ${d.consentVersion}` : '—'}</dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd>{l.statusLabel ?? '—'}</dd>
            </dl>

            <div className="space-y-1">
              <h3 className="font-medium">The visitor’s details</h3>
              {l.erased ? (
                <p className="text-muted-foreground">Erased after the brand’s set time.</p>
              ) : d.details ? (
                <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1" data-testid="lead-details">
                  {Object.entries(d.details.fields).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="break-all">{k === 'phone' && /^\d+$/.test(v) ? `+${v}` : v}</dd>
                    </div>
                  ))}
                </dl>
              ) : d.canSeeDetails && l.state !== 'REFUSED' ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => load(true)}
                  data-testid="show-lead-details"
                >
                  Show details (recorded in the audit log)
                </Button>
              ) : (
                <p className="text-muted-foreground">
                  {l.state === 'REFUSED'
                    ? 'A refused lead keeps no details.'
                    : 'You may not see the details of leads.'}
                </p>
              )}
            </div>

            {d.routings.length > 0 && (
              <div className="space-y-1">
                <h3 className="font-medium">Where it was sent, and why</h3>
                <ol className="space-y-1" data-testid="lead-routings">
                  {d.routings.map((r, i) => (
                    <li key={`${r.createdAt}-${i}`} className="rounded border p-2" data-testid="lead-routing">
                      <div>
                        {when(r.createdAt)} · <strong>{ROUTING_LABEL[r.outcome] ?? r.outcome}</strong>
                        {r.targetOfferId &&
                          ` ${d.offerNames[r.targetOfferId]?.offer ?? ''} (${d.offerNames[r.targetOfferId]?.advertiser ?? ''})`}
                      </div>
                      {r.reason && <div className="text-muted-foreground">{r.reason}</div>}
                      {r.plan?.verdicts?.length > 0 &&
                        ['chosen', 'waiting', 'nobody'].includes(r.outcome) && (
                          <ul className="mt-1 text-xs text-muted-foreground">
                            {r.plan.verdicts.map((v) => (
                              <li key={v.routeId}>
                                {d.offerNames[v.targetOfferId]?.offer ?? v.targetOfferId}:{' '}
                                {VERDICT_LABEL[v.verdict] ?? v.verdict}
                                {v.opensAt && `, from ${when(v.opensAt)}`}
                              </li>
                            ))}
                          </ul>
                        )}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className="space-y-1">
              <h3 className="font-medium">Tries</h3>
              {!d.tries.length ? (
                <p className="text-muted-foreground">Not sent yet.</p>
              ) : (
                <ol className="space-y-1" data-testid="lead-tries">
                  {d.tries.map((t) => (
                    <li key={t.number} className="rounded border p-2">
                      <div>
                        {t.number}. {when(t.startedAt)} · <strong>{t.outcome}</strong>
                        {t.targetOfferId &&
                          d.offerNames[t.targetOfferId] &&
                          ` · ${d.offerNames[t.targetOfferId]?.offer}`}
                        {t.code != null && ` · HTTP ${t.code}`}
                        {t.ms != null && ` · ${t.ms} ms`}
                      </div>
                      {t.error && <div className="text-muted-foreground">{t.error}</div>}
                      {t.answer && (
                        <pre className="mt-1 overflow-x-auto rounded bg-muted p-1 text-xs whitespace-pre-wrap">
                          {t.answer}
                        </pre>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="space-y-1">
              <h3 className="font-medium">Statuses</h3>
              {!d.statusChanges.length ? (
                <p className="text-muted-foreground">None reported yet.</p>
              ) : (
                <ul className="space-y-1">
                  {d.statusChanges.map((c) => (
                    <li key={c.id}>
                      {when(c.createdAt)} · {d.statuses.find((s) => s.key === c.status)?.label.en ?? c.status}
                      {c.theirs && <span className="text-muted-foreground"> (“{c.theirs}”)</span>} ·{' '}
                      {c.source === 'staff' ? 'set by staff' : 'from the advertiser'}
                      {c.note && <span className="text-muted-foreground"> · {c.note}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {canManage && (
              <div className="space-y-3 border-t pt-3">
                {['FAILED', 'UNCLEAR', 'REJECTED', 'WAITING'].includes(l.state) && !l.erased && (
                  <Button
                    onClick={() => act({ action: 'send_again' }, 'The lead will be sent again')}
                    data-testid="send-lead-again"
                  >
                    Send again
                  </Button>
                )}
                {l.state === 'UNCLEAR' && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="arrived-id">The advertiser’s ID (optional)</Label>
                      <Input
                        id="arrived-id"
                        value={externalId}
                        onChange={(e) => setExternalId(e.target.value)}
                      />
                    </div>
                    <Button
                      variant="outline"
                      onClick={() =>
                        act({ action: 'arrived', externalId: externalId || null }, 'Marked as arrived')
                      }
                      data-testid="lead-arrived"
                    >
                      The advertiser has it
                    </Button>
                  </div>
                )}
                {l.state !== 'REFUSED' && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <Label>Set the status</Label>
                      <Select value={status} onValueChange={setStatus}>
                        <SelectTrigger aria-label="New lead status" className="w-48">
                          <SelectValue placeholder="Choose" />
                        </SelectTrigger>
                        <SelectContent>
                          {d.statuses.map((s) => (
                            <SelectItem key={s.key} value={s.key}>
                              {s.label.en}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button
                      variant="outline"
                      disabled={!status}
                      onClick={() => act({ action: 'status', status, note: null }, 'Status set')}
                    >
                      Set
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
