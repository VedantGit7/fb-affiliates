'use client';

/** Slack and Discord channels that get staff alerts (BEY-16): what each gets, a test, pausing. */
import { Loader2, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';

interface Channel {
  id: string;
  kind: string;
  name: string;
  categories: string[];
  isActive: boolean;
  createdBy: string | null;
  last: { status: 'SENT' | 'FAILED'; error: string | null; createdAt: string } | null;
}
interface Data {
  channels: Channel[];
  kinds: { key: string; label: string; example: string; help: string }[];
  categories: { key: string; label: string }[];
}
interface Form {
  /** null: a new channel */
  id: string | null;
  kind: string;
  name: string;
  url: string;
  categories: string[];
}
const URL_ = '/api/admin/alert-channels';

export function AlertChannels({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [problem, setProblem] = useState('');
  const [form, setForm] = useState<Form | null>(null);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => api<Data>(URL_).then(setData, (e) => setProblem((e as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (problem) return <p className="text-sm text-muted-foreground">{problem}</p>;
  if (!data) return <Skeleton className="h-64" />;
  const kind = data.kinds.find((k) => k.key === form?.kind);
  const label = (key: string) => data.categories.find((c) => c.key === key)?.label ?? key;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4 space-y-0">
        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
          <CardTitle className="text-base">Staff alerts in Slack and Discord</CardTitle>
          <CardDescription className="max-w-prose">
            What staff see under the bell, also in a channel. Alerts name partners, whoever manages them, so
            choose channels that only staff can read.
          </CardDescription>
        </div>
        {canManage && (
          <Button
            onClick={() =>
              setForm({
                id: null,
                kind: data.kinds[0]?.key ?? '',
                name: '',
                url: '',
                categories: data.categories.map((c) => c.key),
              })
            }
          >
            <Plus className="mr-1 h-4 w-4" /> Add channel
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {data.channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">No channels yet.</p>
        ) : (
          <ul className="divide-y rounded-md border" aria-label="Alert channels">
            {data.channels.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4">
                <div className="min-w-0 flex-1 basis-64 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-words font-medium">{c.name}</span>
                    <Badge variant="outline">
                      {data.kinds.find((k) => k.key === c.kind)?.label ?? c.kind}
                    </Badge>
                    {!c.isActive && <Badge variant="secondary">Paused</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {c.categories.length === data.categories.length
                      ? 'All alerts'
                      : c.categories.map(label).join(', ')}
                  </p>
                  {c.last && (
                    <p
                      className={`text-xs ${c.last.status === 'FAILED' ? 'text-destructive' : 'text-muted-foreground'}`}
                    >
                      Last alert {new Date(c.last.createdAt).toLocaleString()}
                      {c.last.status === 'FAILED' && `: ${c.last.error ?? 'not delivered'}`}
                    </p>
                  )}
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Switch
                      checked={c.isActive}
                      disabled={!!busy}
                      aria-label={`${c.name}: alerts on`}
                      onCheckedChange={(isActive) =>
                        run('toggle', async () => {
                          await api(`${URL_}/${c.id}`, { method: 'PATCH', json: { isActive } });
                        })
                      }
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() =>
                        run(`test:${c.id}`, async () => {
                          const r = await api<{ ok: boolean; error: string | null }>(`${URL_}/${c.id}`, {
                            method: 'POST',
                          });
                          if (r.ok) toast.success(`Sent. Look in ${c.name}`);
                          else toast.error(r.error ?? 'Not delivered', { duration: 10_000 });
                        })
                      }
                    >
                      {busy === `test:${c.id}` ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="mr-1 h-3.5 w-3.5" />
                      )}{' '}
                      Test
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Edit ${c.name}`}
                      onClick={() =>
                        setForm({ id: c.id, kind: c.kind, name: c.name, url: '', categories: c.categories })
                      }
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Delete ${c.name}`}
                      onClick={() => setDeleting(c)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form?.id ? 'Edit channel' : 'Add a channel'}</DialogTitle>
            <DialogDescription>{kind?.help}</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4">
              {!form.id && (
                <div className="space-y-1.5">
                  <Label htmlFor="ac-kind">Service</Label>
                  <Select value={form.kind} onValueChange={(k) => setForm({ ...form, kind: k })}>
                    <SelectTrigger id="ac-kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.kinds.map((k) => (
                        <SelectItem key={k.key} value={k.key}>
                          {k.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="ac-name">Name</Label>
                <Input
                  id="ac-name"
                  value={form.name}
                  maxLength={80}
                  placeholder="#partners"
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ac-url">Webhook address</Label>
                <Input
                  id="ac-url"
                  type="password"
                  autoComplete="off"
                  value={form.url}
                  placeholder={form.id ? 'Saved. Enter a new one to replace it' : kind?.example}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Alerts</legend>
                {data.categories.map((c) => (
                  <div key={c.key} className="flex items-center gap-2">
                    <Checkbox
                      id={`ac-${c.key}`}
                      checked={form.categories.includes(c.key)}
                      onCheckedChange={(on) =>
                        setForm({
                          ...form,
                          categories: on
                            ? [...form.categories, c.key]
                            : form.categories.filter((x) => x !== c.key),
                        })
                      }
                    />
                    <Label htmlFor={`ac-${c.key}`} className="font-normal">
                      {c.label}
                    </Label>
                  </div>
                ))}
              </fieldset>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button
              disabled={!!busy}
              onClick={() =>
                run('save', async () => {
                  const { id, kind: k, name, url, categories } = form as Form;
                  if (id)
                    await api(`${URL_}/${id}`, {
                      method: 'PATCH',
                      json: { name, categories, ...(url.trim() && { url }) },
                    });
                  else await api(URL_, { json: { kind: k, name, url, categories } });
                  setForm(null);
                  toast.success(id ? 'Saved' : 'Channel added. Send a test to check it');
                })
              }
            >
              {form?.id ? 'Save' : 'Add channel'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete “{deleting?.name}”?</DialogTitle>
            <DialogDescription>It gets no more alerts. The channel itself is not touched.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() =>
                run('delete', async () => {
                  await api(`${URL_}/${deleting?.id}`, { method: 'DELETE' });
                  setDeleting(null);
                  toast.success('Channel deleted');
                })
              }
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
