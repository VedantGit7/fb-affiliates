'use client';

/**
 * Partner agreements (ONB-2, ONB-7). Each has versions: published ones are kept for ever with
 * how many partners accepted them; the next version is written as a draft and then published,
 * either asking every partner to accept it again at their next sign-in or, for corrections,
 * not.
 */
import { FileText, Loader2, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AgreementText } from '@/components/compliance-badge';
import { errorOf, shortDate } from '@/components/compliance-types';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface Version {
  id: string;
  version: number;
  changes: string | null;
  requireReacceptance: boolean;
  publishedAt: string | null;
  publishedBy?: string | null;
  updatedAt: string;
  acceptances: number;
  body?: string;
}
interface Agreement {
  id: string;
  title: string;
  profiles: { id: string; name: string; required: boolean }[];
  versions: Version[];
}

export function ComplianceAgreements() {
  const { user } = useAuth();
  const canManage = !!user?.permissions?.includes('compliance.manage');
  const [list, setList] = useState<Agreement[] | null>(null);
  const [creating, setCreating] = useState<{ title: string; body: string } | null>(null);
  const [editing, setEditing] = useState<{
    a: Agreement;
    title: string;
    body: string;
    changes: string;
  } | null>(null);
  const [publishing, setPublishing] = useState<{ a: Agreement; draft: Version; again: 'yes' | 'no' } | null>(
    null,
  );
  const [reading, setReading] = useState<{ title: string; v: Version } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/compliance/agreements');
    if (!res.ok) return toast.error(await errorOf(res, 'Could not load the agreements'));
    setList((await res.json()).agreements);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const full = async (a: Agreement) => {
    const res = await fetch(`/api/admin/compliance/agreements/${a.id}`);
    if (!res.ok) {
      toast.error(await errorOf(res));
      return null;
    }
    return (await res.json()).versions as Version[];
  };

  async function openEditor(a: Agreement) {
    const versions = await full(a);
    if (!versions) return;
    const draft = versions.find((v) => !v.publishedAt);
    const base = draft ?? versions[0];
    setError('');
    setEditing({ a, title: a.title, body: base?.body ?? '', changes: draft?.changes ?? '' });
  }

  async function read(a: Agreement, v: Version) {
    const versions = await full(a);
    const withBody = versions?.find((x) => x.id === v.id);
    if (withBody) setReading({ title: a.title, v: withBody });
  }

  async function send(url: string, method: string, body: unknown, done: string) {
    setBusy(true);
    setError('');
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    setBusy(false);
    if (!res.ok) {
      setError(await errorOf(res));
      return false;
    }
    toast.success(done);
    load();
    return true;
  }

  if (!list) return <Skeleton className="h-48 w-full" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Partners accept an agreement when they apply, and again when you publish a version that asks for it.
          Each acceptance keeps the time and the network it came from.
        </p>
        {canManage && (
          <Button
            size="sm"
            onClick={() => {
              setError('');
              setCreating({ title: '', body: '' });
            }}
          >
            <Plus className="mr-2 h-4 w-4" />
            New agreement
          </Button>
        )}
      </div>
      {list.map((a) => {
        const draft = a.versions.find((v) => !v.publishedAt);
        const current = a.versions.find((v) => v.publishedAt);
        return (
          <Card key={a.id} data-testid="agreement">
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
              <div className="min-w-0">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  {a.title}
                  {current ? (
                    <Badge variant="secondary">Version {current.version} in use</Badge>
                  ) : (
                    <Badge variant="outline">Not published</Badge>
                  )}
                  {draft && <Badge variant="outline">Draft of version {draft.version}</Badge>}
                </CardTitle>
                <CardDescription>
                  {a.profiles.length
                    ? `Asked for by ${a.profiles.map((p) => p.name + (p.required ? '' : ' (optional)')).join(', ')}`
                    : 'No profile asks for it yet: add it to a profile under Profiles'}
                </CardDescription>
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => openEditor(a)}>
                    <Pencil className="mr-2 h-4 w-4" />
                    {draft ? 'Edit draft' : 'Write a new version'}
                  </Button>
                  {draft && (
                    <Button
                      size="sm"
                      onClick={() => {
                        setError('');
                        setPublishing({ a, draft, again: current ? 'yes' : 'no' });
                      }}
                    >
                      <Send className="mr-2 h-4 w-4" />
                      Publish version {draft.version}
                    </Button>
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent>
              <ul className="divide-y text-sm" data-testid="agreement-versions">
                {a.versions.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <span className="font-medium">Version {v.version}</span>
                      <span className="text-muted-foreground">
                        {v.publishedAt
                          ? ` · published ${shortDate(v.publishedAt)}${v.publishedBy ? ` by ${v.publishedBy}` : ''} · ${
                              v.acceptances === 1 ? '1 acceptance' : `${v.acceptances} acceptances`
                            }${v.version > 1 ? (v.requireReacceptance ? ' · accepted again' : ' · correction') : ''}`
                          : ` · draft, saved ${shortDate(v.updatedAt)}`}
                      </span>
                      {v.changes && <div className="text-xs text-muted-foreground">{v.changes}</div>}
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => read(a, v)}>
                        <FileText className="mr-2 h-4 w-4" />
                        Read
                      </Button>
                      {!v.publishedAt && canManage && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="Delete the draft"
                          onClick={() =>
                            send(
                              `/api/admin/compliance/agreements/${a.id}?draft=1`,
                              'DELETE',
                              undefined,
                              'Draft deleted',
                            )
                          }
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}

      <Dialog open={!!creating} onOpenChange={(o) => !o && setCreating(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {creating && (
            <>
              <DialogHeader>
                <DialogTitle>New agreement</DialogTitle>
                <DialogDescription>
                  It is saved as a draft of version 1; publish it when it is ready.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="a-title">Title</Label>
                  <Input
                    id="a-title"
                    maxLength={120}
                    value={creating.title}
                    onChange={(e) => setCreating({ ...creating, title: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="a-body">Text</Label>
                  <Textarea
                    id="a-body"
                    rows={14}
                    value={creating.body}
                    onChange={(e) => setCreating({ ...creating, body: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">
                    Plain text; blank lines start new paragraphs.
                  </p>
                </div>
                {error && (
                  <p className="text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCreating(null)}>
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    const ok = await send(
                      '/api/admin/compliance/agreements',
                      'POST',
                      creating,
                      'Agreement saved as a draft',
                    );
                    if (ok) setCreating(null);
                  }}
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save draft
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {editing && (
            <>
              <DialogHeader>
                <DialogTitle>Draft the next version of {editing.a.title}</DialogTitle>
                <DialogDescription>Partners see nothing until you publish it.</DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="space-y-1">
                  <Label htmlFor="e-title">Title</Label>
                  <Input
                    id="e-title"
                    maxLength={120}
                    value={editing.title}
                    onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="e-changes">What changed (partners see this)</Label>
                  <Input
                    id="e-changes"
                    maxLength={1000}
                    value={editing.changes}
                    onChange={(e) => setEditing({ ...editing, changes: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="e-body">Text</Label>
                  <Textarea
                    id="e-body"
                    rows={16}
                    value={editing.body}
                    onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                  />
                </div>
                {error && (
                  <p className="text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    const ok = await send(
                      `/api/admin/compliance/agreements/${editing.a.id}`,
                      'PUT',
                      {
                        ...(editing.title !== editing.a.title && { title: editing.title }),
                        draft: { body: editing.body, changes: editing.changes || null },
                      },
                      'Draft saved',
                    );
                    if (ok) setEditing(null);
                  }}
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save draft
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!publishing} onOpenChange={(o) => !o && setPublishing(null)}>
        <DialogContent>
          {publishing && (
            <>
              <DialogHeader>
                <DialogTitle>
                  Publish version {publishing.draft.version} of {publishing.a.title}?
                </DialogTitle>
                <DialogDescription>
                  New applicants accept this version from now on. A published version cannot be changed.
                </DialogDescription>
              </DialogHeader>
              {publishing.a.versions.some((v) => v.publishedAt) && (
                <RadioGroup
                  value={publishing.again}
                  onValueChange={(v) => setPublishing({ ...publishing, again: v as 'yes' | 'no' })}
                  className="space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <RadioGroupItem id="again-yes" value="yes" className="mt-1" />
                    <Label htmlFor="again-yes" className="font-normal leading-snug">
                      <span className="font-medium">Partners must accept it again.</span> At their next
                      sign-in they see it before anything else; their payments wait until they do.
                    </Label>
                  </div>
                  <div className="flex items-start gap-2">
                    <RadioGroupItem id="again-no" value="no" className="mt-1" />
                    <Label htmlFor="again-no" className="font-normal leading-snug">
                      <span className="font-medium">A correction:</span> partners who accepted an earlier
                      version are not asked again.
                    </Label>
                  </div>
                </RadioGroup>
              )}
              {error && (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => setPublishing(null)}>
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  onClick={async () => {
                    const ok = await send(
                      `/api/admin/compliance/agreements/${publishing.a.id}/publish`,
                      'POST',
                      { requireReacceptance: publishing.again === 'yes' },
                      `Version ${publishing.draft.version} published`,
                    );
                    if (ok) setPublishing(null);
                  }}
                >
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Publish
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!reading} onOpenChange={(o) => !o && setReading(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {reading && (
            <>
              <DialogHeader>
                <DialogTitle>{reading.title}</DialogTitle>
                <DialogDescription>
                  Version {reading.v.version}
                  {reading.v.publishedAt ? `, published ${shortDate(reading.v.publishedAt)}` : ', draft'}
                  {reading.v.changes ? ` · ${reading.v.changes}` : ''}
                </DialogDescription>
              </DialogHeader>
              <AgreementText body={reading.v.body ?? ''} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
