'use client';

/**
 * One competition (SPEC GAM-2): the form with everything in it, a preview on past days, the
 * partners with their places and prizes, the approval, and the changes partners were told about.
 */
import { changedParts } from '@fb/shared/competitions';
import { ArrowLeft, Ban, Copy, Loader2, Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CompetitionForm, type Doc, docOf } from '@/components/admin/competition-form';
import {
  ApprovalCard,
  CompetitionChanges,
  CompetitionPartners,
  CompetitionPreview,
  RankingCheck,
} from '@/components/admin/competition-results';
import {
  type Competition,
  loadCompetitions,
  type Options,
  PART,
  STATE,
  titleOf,
} from '@/components/admin/competition-shared';
import { LocalField } from '@/components/admin/loyalty-form';
import { api, day, moneyIn, when } from '@/components/admin/loyalty-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const EMPTY = { text: '', texts: {} as Record<string, string> };

export default function CompetitionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const can = (p: string) => user?.permissions?.includes(p) ?? false;
  const canManage = can('plans.manage');
  const [c, setC] = useState<Competition | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [saved, setSaved] = useState<Doc | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [tab, setTab] = useState('setup');
  const [reason, setReason] = useState(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<'publish' | 'cancel' | 'delete' | null>(null);

  const reset = useCallback((d: Doc | null) => {
    setDoc(d);
    setReason(EMPTY);
    setLoaded((n) => n + 1);
  }, []);
  const show = useCallback(
    (x: Competition) => {
      setC(x);
      const d = docOf(x);
      setSaved(d);
      reset(d);
    },
    [reset],
  );
  /** The figures and state again; the form keeps what was typed */
  const reload = useCallback(
    () =>
      api<{ competition: Competition }>(`/api/admin/competitions/${id}`)
        .then((r) => setC(r.competition))
        .catch(() => {}),
    [id],
  );
  useEffect(() => {
    Promise.all([loadCompetitions(), api<{ competition: Competition }>(`/api/admin/competitions/${id}`)])
      .then(([{ options: o }, r]) => {
        setOptions(o);
        show(r.competition);
        if (['RUNNING', 'REVIEW', 'FINISHED'].includes(r.competition.state)) setTab('partners');
      })
      .catch((e) => {
        toast.error(errorText(e, 'Could not load the competition'));
        router.replace('/admin/competitions');
      });
  }, [id, router, show]);

  if (!c || !options || !doc || !saved)
    return (
      <div className="p-6">
        <Skeleton className="h-96 w-full" />
      </div>
    );

  const dirty = JSON.stringify(doc) !== JSON.stringify(saved);
  const draft = c.state === 'DRAFT';
  const parts = draft ? [] : changedParts(saved, doc);
  const title = titleOf(c);

  const act = async (name: string, f: () => Promise<{ competition: Competition; say: string }>) => {
    setBusy(name);
    try {
      const r = await f();
      show(r.competition);
      setAsking(null);
      toast.success(r.say);
    } catch (e) {
      toast.error(errorText(e, 'That did not work'));
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    act('save', async () => {
      const r = await api<{ competition: Competition; parts: string[] }>(`/api/admin/competitions/${id}`, {
        method: 'PUT',
        json: { ...doc, ...(parts.length && { reason: reason.text, reasons: reason.texts }) },
      });
      return {
        competition: r.competition,
        say: r.parts.length && doc.notify ? 'Saved. Those taking part are told.' : 'Saved',
      };
    });
  const leave = async (name: string, f: () => Promise<string>) => {
    setBusy(name);
    try {
      router.push(await f());
    } catch (e) {
      toast.error(errorText(e, 'That did not work'));
      setBusy(null);
    }
  };
  const copy = () =>
    leave('copy', async () => {
      const r = await api<{ competition: Competition }>('/api/admin/competitions', {
        method: 'POST',
        json: { copyOf: id },
      });
      return `/admin/competitions/${r.competition.id}`;
    });
  const ask = (what: 'publish' | 'cancel' | 'delete') => {
    setReason(EMPTY);
    setAsking(what);
  };
  const confirm = () => {
    if (asking === 'delete')
      return leave('delete', async () => {
        await api(`/api/admin/competitions/${id}`, { method: 'DELETE' });
        return '/admin/competitions';
      });
    const json =
      asking === 'cancel'
        ? { action: 'cancel', reason: reason.text, reasons: reason.texts }
        : { action: 'publish' };
    return act(String(asking), async () => {
      const r = await api<{ competition: Competition }>(`/api/admin/competitions/${id}/actions`, {
        method: 'POST',
        json,
      });
      return {
        competition: r.competition,
        say: asking === 'cancel' ? 'Cancelled' : 'Published: partners can see it',
      };
    });
  };

  return (
    <div className="space-y-6 p-6">
      <div className="space-y-3">
        <Link
          href="/admin/competitions"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Competitions
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="break-words text-2xl font-semibold">{title}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Badge className={STATE[c.state].style} data-testid="competition-state">
                {STATE[c.state].label}
              </Badge>
              <span>
                {day(c.startDay)} to {day(c.endDay)}, {c.timeZone.replace(/_/g, ' ')}
              </span>
              {(c.repeat !== 'NONE' || c.number > 1) && <span>round {c.number}</span>}
            </div>
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-2">
              {draft && (
                <>
                  <Button
                    onClick={() => ask('publish')}
                    disabled={!!busy || dirty}
                    title={dirty ? 'Save the form first' : undefined}
                  >
                    <Send className="mr-2 h-4 w-4" /> Publish…
                  </Button>
                  <Button variant="outline" onClick={() => ask('delete')} disabled={!!busy}>
                    <Trash2 className="mr-2 h-4 w-4" /> Delete…
                  </Button>
                </>
              )}
              {(c.state === 'UPCOMING' || c.state === 'RUNNING' || c.state === 'REVIEW') && (
                <Button variant="outline" onClick={() => ask('cancel')} disabled={!!busy}>
                  <Ban className="mr-2 h-4 w-4" /> Cancel it…
                </Button>
              )}
              {!draft && (
                <Button variant="outline" onClick={copy} disabled={!!busy}>
                  <Copy className="mr-2 h-4 w-4" /> Copy
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {c.state === 'REVIEW' && (
        <ApprovalCard
          competition={c}
          options={options}
          canApprove={can('plans.approve')}
          me={user?.id}
          onDone={(x) => (x ? show(x) : reload())}
        />
      )}
      {c.approved && (
        <Alert data-testid="competition-approved">
          <AlertTitle>Prizes approved: {moneyIn(options.currency)(c.paidCents)} to the winners</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>
              By {c.approved.by?.name ?? 'staff'} on {when(c.approved.at)}. The ranking no longer changes.
            </p>
            {c.approved.note && <p>Note: {c.approved.note}</p>}
            <RankingCheck id={c.id} />
          </AlertDescription>
        </Alert>
      )}
      {c.cancelled && (
        <Alert>
          <AlertTitle>Cancelled {when(c.cancelled.at)}</AlertTitle>
          <AlertDescription>{c.cancelled.reason}</AlertDescription>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="setup">Set-up</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <TabsTrigger value="partners">Partners</TabsTrigger>
          <TabsTrigger value="changes">Changes</TabsTrigger>
        </TabsList>
        <TabsContent value="setup" className="space-y-6">
          <CompetitionForm
            key={loaded}
            competition={c}
            doc={doc}
            options={options}
            onChange={setDoc}
            onPicture={(picture) => setC({ ...c, picture })}
            disabled={!canManage}
          />
          {dirty && canManage && (
            <div
              className="sticky bottom-0 z-10 space-y-3 rounded-md border bg-background p-4 shadow-lg"
              data-testid="competition-save"
            >
              {parts.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm">
                    Partners have seen {parts.map((p) => PART[p]).join(' and ')}. They can read what it was
                    before, with your reason.
                  </p>
                  <LocalField
                    label="Reason for the change"
                    id="competition-reason"
                    max={500}
                    value={reason.text}
                    translations={reason.texts}
                    languages={options.languages}
                    onChange={(text, texts) => setReason({ text, texts })}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={save} disabled={!!busy || (parts.length > 0 && !reason.text.trim())}>
                  {busy === 'save' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
                </Button>
                <Button variant="outline" onClick={() => reset(saved)} disabled={!!busy}>
                  Undo changes
                </Button>
                <Button variant="ghost" onClick={() => setTab('preview')}>
                  Preview first
                </Button>
              </div>
            </div>
          )}
        </TabsContent>
        <TabsContent value="preview">
          <CompetitionPreview id={c.id} doc={doc} options={options} />
        </TabsContent>
        <TabsContent value="partners">
          <CompetitionPartners competition={c} options={options} canManage={canManage} onChanged={reload} />
        </TabsContent>
        <TabsContent value="changes">
          <CompetitionChanges competition={c} options={options} />
        </TabsContent>
      </Tabs>

      {asking && (
        <Dialog open onOpenChange={(o) => !o && setAsking(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {asking === 'publish'
                  ? 'Publish the competition'
                  : asking === 'cancel'
                    ? 'Cancel the competition'
                    : 'Delete the draft'}
              </DialogTitle>
              <DialogDescription>
                {asking === 'publish'
                  ? `Partners it is for see “${title}” with its prizes and scoring${c.notify ? ', and are told about it' : ''}. From then on, a change of the scoring, prizes, ties or last day needs a reason they can read.`
                  : asking === 'cancel'
                    ? 'It stops, nobody wins a prize, and no further round follows. Those taking part read your reason. This cannot be undone.'
                    : 'The draft is deleted. This cannot be undone.'}
              </DialogDescription>
            </DialogHeader>
            {asking === 'cancel' && (
              <LocalField
                label="Reason"
                id="cancel-reason"
                max={500}
                value={reason.text}
                translations={reason.texts}
                languages={options.languages}
                onChange={(text, texts) => setReason({ text, texts })}
              />
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setAsking(null)}>
                Back
              </Button>
              <Button disabled={!!busy || (asking === 'cancel' && !reason.text.trim())} onClick={confirm}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {asking === 'publish' ? 'Publish' : asking === 'cancel' ? 'Cancel the competition' : 'Delete'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
