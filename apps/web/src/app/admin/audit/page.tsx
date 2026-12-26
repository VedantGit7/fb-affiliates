'use client';

/**
 * The audit log (SPEC SEC-5): every staff action on partners, plans, payments, settings and
 * staff, partners' own security changes and every export, with a shortened address. Entries
 * cannot be changed or deleted. Secret values are never written to it.
 */
import { Download, RefreshCw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';

interface Entry {
  id: string;
  createdAt: string;
  actorType: string;
  action: string;
  objectType: string;
  objectId: string;
  payload: unknown;
  ipPrefix: string | null;
  userAgent: string | null;
  actor: { id: string; name: string; email: string; partner: boolean } | null;
}

interface Data {
  entries: Entry[];
  nextCursor: string | null;
  staff: { id: string; name: string; email: string }[];
  actions: string[];
}

/** Links to the record's page, where there is one. */
function objectHref(type: string, id: string): string | null {
  if (!id) return null;
  switch (type.toLowerCase()) {
    case 'affiliate':
      return `/admin/partners/${id}`;
    case 'trader':
      return `/admin/traders/${id}`;
    default:
      return null;
  }
}

const label = (s: string) => s.replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export default function AuditPage() {
  return (
    <Suspense>
      <AuditView />
    </Suspense>
  );
}

function AuditView() {
  const { user, loading: authLoading } = useAuth();
  const params = useSearchParams();
  const [actor, setActor] = useState(params.get('actor') ?? 'all');
  const [action, setAction] = useState(params.get('action') ?? 'all');
  const [objectId, setObjectId] = useState(params.get('objectId') ?? '');
  const [objectQuery, setObjectQuery] = useState(objectId);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<Data | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setObjectQuery(objectId.trim()), 300);
    return () => clearTimeout(t);
  }, [objectId]);

  const query = useCallback(() => {
    const q = new URLSearchParams();
    if (actor !== 'all') q.set('actor', actor);
    if (action !== 'all') q.set('action', action);
    if (objectQuery) q.set('objectId', objectQuery);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return q;
  }, [actor, action, objectQuery, from, to]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/audit?${query()}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not load the audit log');
      setData(body);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [query]);

  useEffect(() => {
    if (!authLoading && user) load();
  }, [authLoading, user, load]);

  async function more() {
    if (!data?.nextCursor) return;
    setLoadingMore(true);
    try {
      const q = query();
      q.set('cursor', data.nextCursor);
      const res = await fetch(`/api/admin/audit?${q}`);
      const body = (await res.json()) as Data;
      if (!res.ok) throw new Error('Could not load more');
      setData({ ...body, entries: [...data.entries, ...body.entries] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  const exportHref = () => {
    const q = query();
    q.set('format', 'csv');
    return `/api/admin/audit?${q}`;
  };

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-60 flex-1">
          <h1 className="text-2xl font-semibold">Audit log</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Who changed what, and when. Entries cannot be changed or deleted. Addresses are shortened and
            secret values are never recorded.
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <a href={exportHref()}>
              <Download className="mr-1 h-4 w-4" /> Export CSV
            </a>
          </Button>
          <Button variant="outline" size="icon" title="Refresh" onClick={load}>
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-end gap-3 space-y-0">
          <div className="min-w-60 flex-1">
            <CardTitle>Entries</CardTitle>
            <CardDescription>Newest first. Exports are recorded here too.</CardDescription>
          </div>
          <Select value={actor} onValueChange={setActor}>
            <SelectTrigger className="w-48" aria-label="Who">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Anyone</SelectItem>
              <SelectItem value="system">System</SelectItem>
              {data?.staff.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={action} onValueChange={setAction}>
            <SelectTrigger className="w-56" aria-label="Action">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any action</SelectItem>
              {data?.actions.map((a) => (
                <SelectItem key={a} value={a}>
                  {a}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            aria-label="Record ID"
            placeholder="Record ID"
            className="w-48"
            value={objectId}
            onChange={(e) => setObjectId(e.target.value)}
          />
          <Input
            aria-label="From"
            type="date"
            className="w-40"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <Input
            aria-label="To"
            type="date"
            className="w-40"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!data ? (
            <Skeleton className="h-24 w-full" />
          ) : data.entries.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Nothing recorded for these filters.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">Time</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Record</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead className="whitespace-nowrap">From</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.entries.map((e) => {
                  const href = objectHref(e.objectType, e.objectId);
                  const details = JSON.stringify(e.payload ?? {}, null, 2);
                  return (
                    <TableRow key={e.id} className="align-top">
                      <TableCell className="whitespace-nowrap text-xs">{dateTime(e.createdAt)}</TableCell>
                      <TableCell className="min-w-[9rem] max-w-[16rem] whitespace-normal break-words text-sm">
                        {e.actor ? (
                          <>
                            {e.actor.name}
                            {e.actor.partner && (
                              <Badge variant="outline" className="ml-1">
                                Partner
                              </Badge>
                            )}
                            <div className="text-xs text-muted-foreground">{e.actor.email}</div>
                          </>
                        ) : (
                          <span className="text-muted-foreground">
                            {e.actorType === 'user' ? 'Deleted user' : label(e.actorType)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="min-w-[9rem] max-w-[16rem] whitespace-normal break-words">
                        <code className="text-xs">{e.action}</code>
                      </TableCell>
                      <TableCell className="min-w-[8rem] max-w-[16rem] whitespace-normal break-words text-xs">
                        <div>{label(e.objectType)}</div>
                        {e.objectId &&
                          (href ? (
                            <a className="text-muted-foreground hover:underline" href={href}>
                              {e.objectId}
                            </a>
                          ) : (
                            <span className="text-muted-foreground">{e.objectId}</span>
                          ))}
                      </TableCell>
                      <TableCell className="min-w-[10rem] max-w-[22rem] whitespace-normal">
                        {details === '{}' ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer text-xs text-muted-foreground">Show</summary>
                            <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">
                              {details}
                            </pre>
                          </details>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs" title={e.userAgent ?? undefined}>
                        {e.ipPrefix ?? '—'}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {data?.nextCursor && (
            <div className="pt-4 text-center">
              <Button variant="outline" onClick={more} disabled={loadingMore}>
                Show more
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
