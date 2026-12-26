'use client';

/**
 * Data operations (SPEC MTR-7, EVT-7, BEY-14, TRK-13):
 * - Needs attention: events that failed, wait (no rate, refund before purchase), found no partner,
 *   or carried a product we do not know; failed ones can be processed again.
 * - Field mapping: where each connector reads the click or partner code, other platform IDs for
 *   each product, and "sync again from a date".
 * - Imports: CSV backfill of events, partners, traders, links and balances from another tool,
 *   and bulk moves of traders; a dry run first, and an undo.
 * - Scheduled moves: trader moves waiting for their day, which can be cancelled.
 */
import { Download, Loader2, RefreshCw, Undo2, Upload } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

async function api<T>(url: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.json !== undefined ? 'POST' : 'GET'),
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const dateTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const dateOnly = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }) : '—';
const words = (s: string) => s.toLowerCase().replaceAll('_', ' ');

const TABS = [
  { key: 'attention', label: 'Needs attention' },
  { key: 'mapping', label: 'Field mapping' },
  { key: 'imports', label: 'Imports' },
  { key: 'moves', label: 'Scheduled moves' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export default function DataPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <DataOperations />
    </Suspense>
  );
}

function DataOperations() {
  const { user } = useAuth();
  const canManage = user?.permissions?.includes('data.manage') ?? false;
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab = (TABS.some((t) => t.key === sp.get('tab')) ? sp.get('tab') : 'attention') as TabKey;
  const setTab = (t: string) => router.replace(t === 'attention' ? pathname : `${pathname}?tab=${t}`);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Data operations</h1>
        <p className="text-muted-foreground">
          Events that need a look, how platform records map to ours, CSV imports and scheduled trader moves.
        </p>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          {TABS.map((t) => (
            <TabsTrigger key={t.key} value={t.key}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="attention" className="mt-4">
          {tab === 'attention' && <Attention canManage={canManage} />}
        </TabsContent>
        <TabsContent value="mapping" className="mt-4">
          {tab === 'mapping' && <Mapping canManage={canManage} />}
        </TabsContent>
        <TabsContent value="imports" className="mt-4">
          {tab === 'imports' && <Imports canManage={canManage} />}
        </TabsContent>
        <TabsContent value="moves" className="mt-4">
          {tab === 'moves' && <Moves canManage={canManage} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Needs attention ──

const VIEWS = [
  { key: 'failed', label: 'Failed', help: 'Could not be processed. Fix the cause, then process them again.' },
  {
    key: 'waiting',
    label: 'Waiting',
    help: 'Waiting for an exchange rate or for the purchase a refund belongs to. They are retried for 7 days, then fail.',
  },
  {
    key: 'unattributed',
    label: 'No partner',
    help: 'No click, partner code or promo code matched. Give the trader a partner on their page if you know who referred them.',
  },
  {
    key: 'unknown-product',
    label: 'Unknown product',
    help: 'The product ID matched no product. Map it to a product under Field mapping.',
  },
] as const;
type ViewKey = (typeof VIEWS)[number]['key'];

interface EventRow {
  id: string;
  type: string;
  source: string;
  status: string;
  externalId: string;
  traderId: string | null;
  traderExternalId: string | null;
  productExternalId: string | null;
  amountCents: number | null;
  currency: string | null;
  occurredAt: string;
  error: string | null;
  connector: string | null;
}

function Attention({ canManage }: { canManage: boolean }) {
  const [view, setView] = useState<ViewKey>('failed');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{
    counts: Record<ViewKey, number>;
    rows: EventRow[];
    total: number;
    pageSize: number;
  } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api(`/api/admin/data/events?view=${view}&page=${page}`));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [view, page]);
  useEffect(() => {
    setPicked(new Set());
    void load();
  }, [load]);

  const reprocess = async (ids: string[]) => {
    setBusy(true);
    try {
      const r = await api<{ results: { status: string }[] }>('/api/admin/data/events/reprocess', {
        json: { ids },
      });
      const done = r.results.filter((x) => x.status !== 'FAILED' && x.status !== 'SKIPPED').length;
      toast.success(`${done} of ${ids.length} processed`);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const help = VIEWS.find((v) => v.key === view)?.help;
  const selectable = canManage && view === 'failed';
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap gap-2">
          {VIEWS.map((v) => (
            <Button
              key={v.key}
              size="sm"
              variant={view === v.key ? 'default' : 'outline'}
              onClick={() => {
                setView(v.key);
                setPage(1);
              }}
            >
              {v.label}
              <Badge variant="secondary" className="ml-2">
                {data?.counts[v.key] ?? '…'}
              </Badge>
            </Button>
          ))}
        </div>
        <CardDescription className="pt-2">{help}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {selectable && (data?.rows.length ?? 0) > 0 && (
          <Button size="sm" disabled={busy || !picked.size} onClick={() => reprocess([...picked])}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Process again{picked.size ? ` (${picked.size})` : ''}
          </Button>
        )}
        {!data ? (
          <Skeleton className="h-40" />
        ) : data.rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Nothing here.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {selectable && (
                    <TableHead className="w-8">
                      <Checkbox
                        aria-label="Choose all"
                        checked={picked.size === data.rows.length}
                        onCheckedChange={(v) =>
                          setPicked(v ? new Set(data.rows.map((r) => r.id)) : new Set())
                        }
                      />
                    </TableHead>
                  )}
                  <TableHead>Happened</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Trader</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>Why</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((r) => (
                  <TableRow key={r.id}>
                    {selectable && (
                      <TableCell>
                        <Checkbox
                          aria-label={`Choose ${r.externalId}`}
                          checked={picked.has(r.id)}
                          onCheckedChange={(v) => {
                            const next = new Set(picked);
                            v ? next.add(r.id) : next.delete(r.id);
                            setPicked(next);
                          }}
                        />
                      </TableCell>
                    )}
                    <TableCell className="whitespace-nowrap text-sm">{dateTime(r.occurredAt)}</TableCell>
                    <TableCell className="text-sm">
                      <span className="capitalize">{words(r.type)}</span>
                      <div className="font-mono text-xs text-muted-foreground">{r.externalId}</div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.traderId ? (
                        <Link className="font-mono text-xs underline" href={`/admin/traders/${r.traderId}`}>
                          {r.traderExternalId}
                        </Link>
                      ) : (
                        <span className="font-mono text-xs">{r.traderExternalId ?? '—'}</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{r.productExternalId ?? '—'}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">
                      {r.amountCents != null
                        ? `${(r.amountCents / 100).toFixed(2)} ${r.currency ?? ''}`
                        : '—'}
                    </TableCell>
                    <TableCell className="text-sm">{r.connector ?? words(r.source)}</TableCell>
                    <TableCell className="max-w-72 text-xs text-muted-foreground">{r.error ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {data && data.total > data.pageSize && (
          <div className="flex items-center justify-end gap-2 text-sm">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>
              Page {page} of {Math.ceil(data.total / data.pageSize)}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={page * data.pageSize >= data.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Field mapping ──

interface MappingData {
  connectors: {
    id: string;
    name: string;
    platform: string;
    status: string;
    lastSyncAt: string | null;
    hasSync: boolean;
    defaultFields: string[];
    attributionFields: string[] | null;
  }[];
  products: { id: string; externalId: string; name: string; aliases: string[]; active: boolean }[];
  unknownProducts: { externalId: string; events: number; lastSeen: string | null }[];
}

function Mapping({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<MappingData | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api('/api/admin/data/mapping'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <Skeleton className="h-96" />;
  return (
    <div className="space-y-4">
      {data.connectors.map((c) => (
        <ConnectorMapping key={c.id} c={c} canManage={canManage} reload={load} />
      ))}
      <ProductMapping data={data} canManage={canManage} reload={load} />
    </div>
  );
}

function ConnectorMapping({
  c,
  canManage,
  reload,
}: {
  c: MappingData['connectors'][number];
  canManage: boolean;
  reload: () => Promise<void>;
}) {
  const [fields, setFields] = useState((c.attributionFields ?? []).join('\n'));
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: string[] | null) => {
    setBusy(true);
    try {
      await api('/api/admin/data/mapping/fields', {
        method: 'PATCH',
        json: { connectorId: c.id, attributionFields: value },
      });
      toast.success(value ? 'Fields saved' : 'Back to the platform’s fields');
      if (!value) setFields('');
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const resync = async () => {
    setBusy(true);
    try {
      await api('/api/admin/data/resync', { json: { connectorId: c.id, from } });
      toast.success(`Sync from ${from} queued for ${c.name}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const list = fields
    .split(/[\n,]/)
    .map((f) => f.trim())
    .filter(Boolean);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {c.name}
          <Badge variant="outline">{c.platform}</Badge>
          <Badge variant="secondary">{words(c.status)}</Badge>
        </CardTitle>
        <CardDescription>Last synced {dateTime(c.lastSyncAt)}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-2">
          <Label htmlFor={`fields-${c.id}`}>Where the click or partner code is kept</Label>
          <p className="text-xs text-muted-foreground">
            Fields of the platform’s trader record, as dot paths, checked in order. Leave empty to use the
            platform’s: {c.defaultFields.join(', ') || 'none'}.
          </p>
          <Textarea
            id={`fields-${c.id}`}
            rows={4}
            value={fields}
            disabled={!canManage}
            placeholder="One field per line, e.g. leadDetails.source"
            onChange={(e) => setFields(e.target.value)}
            className="font-mono text-xs"
          />
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy || !list.length} onClick={() => save(list)}>
                Save fields
              </Button>
              {c.attributionFields && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>
                  Use the platform’s
                </Button>
              )}
            </div>
          )}
        </div>
        {c.hasSync && (
          <div className="grid content-start gap-2">
            <Label htmlFor={`from-${c.id}`}>Sync again from a date</Label>
            <p className="text-xs text-muted-foreground">
              Reads everything the platform changed since that day. Records already received are skipped, so
              this only fills gaps (after an outage, or after changing the fields above).
            </p>
            <div className="flex flex-wrap gap-2">
              <Input
                id={`from-${c.id}`}
                type="date"
                className="w-44"
                value={from}
                max={new Date().toISOString().slice(0, 10)}
                disabled={!canManage}
                onChange={(e) => setFrom(e.target.value)}
              />
              {canManage && (
                <Button size="sm" variant="outline" disabled={busy || !from} onClick={resync}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Sync again
                </Button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ProductMapping({
  data,
  canManage,
  reload,
}: {
  data: MappingData;
  canManage: boolean;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const setAliases = async (productId: string, aliases: string[]) => {
    setBusy(true);
    try {
      const r = await api<{ linkedEvents: number }>('/api/admin/data/mapping/products', {
        method: 'PATCH',
        json: { productId, aliases },
      });
      toast.success(
        r.linkedEvents
          ? `Saved; ${r.linkedEvents} event${r.linkedEvents === 1 ? '' : 's'} linked to the product. Run a recalculation for those dates if the product changes the rates.`
          : 'Saved',
      );
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Products</CardTitle>
        <CardDescription>
          Other platform IDs that mean the same product (an old offer, another platform). Events with them are
          counted for the product.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {data.unknownProducts.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Product IDs we do not know</h3>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Platform ID</TableHead>
                    <TableHead>Events</TableHead>
                    <TableHead>Last seen</TableHead>
                    {canManage && <TableHead>Map to</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.unknownProducts.map((u) => (
                    <TableRow key={u.externalId}>
                      <TableCell className="font-mono text-xs">{u.externalId}</TableCell>
                      <TableCell>{u.events}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{dateTime(u.lastSeen)}</TableCell>
                      {canManage && (
                        <TableCell>
                          <Select
                            disabled={busy}
                            onValueChange={(id) => {
                              const p = data.products.find((x) => x.id === id);
                              if (p) void setAliases(p.id, [...p.aliases, u.externalId]);
                            }}
                          >
                            <SelectTrigger className="w-56" aria-label={`Map ${u.externalId} to a product`}>
                              <SelectValue placeholder="Choose a product" />
                            </SelectTrigger>
                            <SelectContent>
                              {data.products.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Platform ID</TableHead>
                <TableHead>Also known as</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.products.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="text-sm">
                    {p.name}
                    {!p.active && (
                      <Badge variant="outline" className="ml-2">
                        inactive
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{p.externalId}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      {p.aliases.map((a) => (
                        <Badge key={a} variant="secondary" className="gap-1 font-mono">
                          {a}
                          {canManage && (
                            <button
                              type="button"
                              className="ml-1 text-muted-foreground hover:text-foreground"
                              aria-label={`Remove ${a}`}
                              disabled={busy}
                              onClick={() =>
                                setAliases(
                                  p.id,
                                  p.aliases.filter((x) => x !== a),
                                )
                              }
                            >
                              ×
                            </button>
                          )}
                        </Badge>
                      ))}
                      {canManage && (
                        <AddAlias disabled={busy} onAdd={(a) => setAliases(p.id, [...p.aliases, a])} />
                      )}
                      {!canManage && !p.aliases.length && (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function AddAlias({ disabled, onAdd }: { disabled: boolean; onAdd: (a: string) => void }) {
  const [v, setV] = useState('');
  return (
    <form
      className="flex gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (v.trim()) onAdd(v.trim());
        setV('');
      }}
    >
      <Input
        className="h-7 w-36 font-mono text-xs"
        placeholder="Add an ID"
        aria-label="Add a platform ID"
        value={v}
        onChange={(e) => setV(e.target.value)}
      />
      <Button size="sm" variant="outline" className="h-7" disabled={disabled || !v.trim()} type="submit">
        Add
      </Button>
    </form>
  );
}

// ── Imports ──

type ImportKind = 'EVENTS' | 'PARTNERS' | 'PARTNER_CHANGES' | 'TRADERS' | 'LINKS' | 'BALANCES' | 'REASSIGN';
interface KindInfo {
  label: string;
  description: string;
  columns: { name: string; required?: boolean; help: string }[];
}
interface Counts {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}
interface Report {
  dryRun: boolean;
  rows: number;
  counts: Counts;
  errors: { line: number; message: string }[];
  jobId?: string;
  invited?: number;
}
interface Job {
  id: string;
  kind: ImportKind;
  status: 'APPLIED' | 'PARTIAL' | 'UNDONE';
  fileName: string;
  rows: number;
  counts: Counts;
  errors: { line: number; message: string }[];
  createdAt: string;
  undoneAt: string | null;
  undoResult: { removed: number; kept: { id: string; reason: string }[] } | null;
  by: string | null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const countsText = (c: Counts) =>
  [
    c.created && `${c.created} new`,
    c.updated && `${c.updated} changed`,
    c.skipped && `${c.skipped} already there`,
    c.failed && `${c.failed} with errors`,
  ]
    .filter(Boolean)
    .join(' · ') || 'nothing';

function Imports({ canManage }: { canManage: boolean }) {
  const [info, setInfo] = useState<{
    kinds: Record<ImportKind, KindInfo>;
    maxRows: number;
    traderPlatforms: { key: string; name: string }[];
    jobs: Job[];
  } | null>(null);
  // ?kind= opens the importer on that kind (the partners grid links to PARTNER_CHANGES)
  const asked = useSearchParams().get('kind');
  const [kind, setKind] = useState<ImportKind>((asked as ImportKind) || 'EVENTS');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [commissions, setCommissions] = useState(false);
  const [traderPlatform, setTraderPlatform] = useState('match_trader');
  const [invite, setInvite] = useState(false);
  const [reason, setReason] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoJob, setUndoJob] = useState<Job | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setInfo(await api('/api/admin/data/imports'));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // The kinds whose file names traders by the platform's ID
  const namesTraders = !!info?.kinds[kind].columns.some((c) => c.name === 'trader_id');
  const options = {
    ...(namesTraders && { traderPlatform }),
    ...(kind === 'EVENTS' && { commissions }),
    ...(kind === 'PARTNERS' && { invite }),
    ...(kind === 'REASSIGN' && reason.trim() && { reason: reason.trim() }),
  };
  const run = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api<{ report: Report }>('/api/admin/data/imports', {
        json: { kind, fileName: file.name, csv: file.text, dryRun, options },
      });
      setReport(r.report);
      if (!dryRun) {
        toast.success(`Imported: ${countsText(r.report.counts)}`);
        setFile(null);
        setInputKey((k) => k + 1);
        await load();
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const undo = async (job: Job) => {
    setBusy(true);
    try {
      const r = await api<{ result: { removed: number; kept: unknown[] } }>(
        `/api/admin/data/imports/${job.id}/undo`,
        { json: {} },
      );
      toast.success(
        `Undone: ${r.result.removed} removed${r.result.kept.length ? `, ${r.result.kept.length} kept` : ''}`,
      );
      setUndoJob(null);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!info) return <Skeleton className="h-96" />;
  const k = info.kinds[kind];
  return (
    <div className="space-y-4">
      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Import a CSV file</CardTitle>
            <CardDescription>
              Up to {info.maxRows.toLocaleString()} rows a file. Check it first: nothing is written until you
              import.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-4">
              <div className="grid gap-2">
                <Label htmlFor="import-kind">What to import</Label>
                <Select
                  value={kind}
                  onValueChange={(v) => {
                    setKind(v as ImportKind);
                    setReport(null);
                  }}
                >
                  <SelectTrigger id="import-kind" className="w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(info.kinds) as ImportKind[]).map((x) => (
                      <SelectItem key={x} value={x}>
                        {info.kinds[x].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {namesTraders && (
                <div className="grid gap-2">
                  <Label htmlFor="import-platform">Trader IDs are from</Label>
                  <Select
                    value={traderPlatform}
                    onValueChange={(v) => {
                      setTraderPlatform(v);
                      setReport(null);
                    }}
                  >
                    <SelectTrigger id="import-platform" className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {info.traderPlatforms.map((p) => (
                        <SelectItem key={p.key} value={p.key}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Button variant="outline" size="sm" asChild>
                <a href={`/api/admin/data/imports/template?kind=${kind}`}>
                  <Download className="mr-2 h-4 w-4" />
                  Template
                </a>
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">{k.description}</p>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Column</TableHead>
                    <TableHead>What goes in it</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {k.columns.map((c) => (
                    <TableRow key={c.name}>
                      <TableCell className="whitespace-nowrap font-mono text-xs">
                        {c.name}
                        {c.required && <span className="text-destructive"> *</span>}
                      </TableCell>
                      <TableCell className="text-sm">{c.help}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {kind === 'EVENTS' && (
              <div className="flex items-start gap-3">
                <Switch id="import-commissions" checked={commissions} onCheckedChange={setCommissions} />
                <div className="grid gap-1">
                  <Label htmlFor="import-commissions">Work out commissions</Label>
                  <p className="text-xs text-muted-foreground">
                    Off: the events count in reports but earn nothing (they were paid in the old tool).
                    Partners get no emails or postbacks for imported events either way.
                  </p>
                </div>
              </div>
            )}
            {kind === 'PARTNERS' && (
              <div className="flex items-start gap-3">
                <Switch id="import-invite" checked={invite} onCheckedChange={setInvite} />
                <div className="grid gap-1">
                  <Label htmlFor="import-invite">Email each new partner an invitation</Label>
                  <p className="text-xs text-muted-foreground">Off: invite them later from their page.</p>
                </div>
              </div>
            )}
            {kind === 'REASSIGN' && (
              <div className="grid max-w-xl gap-2">
                <Label htmlFor="import-reason">Reason for rows without one</Label>
                <Input
                  id="import-reason"
                  value={reason}
                  maxLength={500}
                  placeholder="e.g. Partner left the program"
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Label
                htmlFor="import-file"
                className="inline-flex cursor-pointer items-center rounded-md border px-3 py-2 text-sm hover:bg-muted"
              >
                <Upload className="mr-2 h-4 w-4" />
                {file ? file.name : 'Choose a CSV file'}
              </Label>
              <input
                key={inputKey}
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  setReport(null);
                  if (!f) return setFile(null);
                  if (f.size > 2_000_000) {
                    toast.error('The file is too big (2 MB at most)');
                    return;
                  }
                  setFile({ name: f.name, text: await f.text() });
                }}
              />
              <Button variant="outline" disabled={!file || busy} onClick={() => run(true)}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Check file
              </Button>
              <Button
                disabled={
                  !file || busy || !report?.dryRun || report.counts.created + report.counts.updated === 0
                }
                onClick={() => run(false)}
              >
                Import
                {report?.dryRun ? ` ${plural(report.counts.created + report.counts.updated, 'row')}` : ''}
              </Button>
            </div>
            {report && <ReportView report={report} />}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Past imports</CardTitle>
        </CardHeader>
        <CardContent>
          {info.jobs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No imports yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Result</TableHead>
                    {canManage && <TableHead className="text-right">Undo</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {info.jobs.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell className="min-w-28 text-sm">
                        {dateTime(j.createdAt)}
                        <div className="text-xs text-muted-foreground">{j.by ?? ''}</div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {info.kinds[j.kind]?.label ?? j.kind}
                        <div className="max-w-48 truncate text-xs text-muted-foreground" title={j.fileName}>
                          {j.fileName}
                        </div>
                      </TableCell>
                      <TableCell className="min-w-40 text-sm">
                        {plural(j.rows, 'row')}: {countsText(j.counts)}
                        {j.undoResult && (
                          <div className="text-xs text-muted-foreground">
                            Undo removed {j.undoResult.removed}
                            {j.undoResult.kept.length ? `, kept ${j.undoResult.kept.length}` : ''}
                            {j.undoResult.kept[0] ? ` (${j.undoResult.kept[0].reason})` : ''}
                          </div>
                        )}
                        <Badge
                          className="mt-1 flex w-fit"
                          variant={
                            j.status === 'UNDONE'
                              ? 'outline'
                              : j.status === 'PARTIAL'
                                ? 'secondary'
                                : 'default'
                          }
                        >
                          {j.status === 'APPLIED'
                            ? 'Imported'
                            : j.status === 'PARTIAL'
                              ? 'Some rows left out'
                              : 'Undone'}
                        </Badge>
                      </TableCell>
                      {canManage && (
                        <TableCell className="text-right">
                          {j.status !== 'UNDONE' && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setUndoJob(j)}>
                              <Undo2 className="mr-2 h-4 w-4" />
                              Undo
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!undoJob} onOpenChange={(o) => !o && setUndoJob(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Undo this import?</DialogTitle>
            <DialogDescription>
              {undoJob && `${info.kinds[undoJob.kind]?.label} from ${undoJob.fileName}. `}
              What is still safe to remove is removed. Anything used since (an event with commissions, a
              partner or link with traffic) is kept, and you will see why. Balances get an opposite
              adjustment; moved traders go back.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUndoJob(null)}>
              Keep it
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => undoJob && undo(undoJob)}>
              Undo import
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReportView({ report }: { report: Report }) {
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <p className="font-medium">
        {report.dryRun ? 'Check: ' : 'Imported: '}
        {plural(report.rows, 'row')}, {countsText(report.counts)}
        {report.invited ? ` · ${report.invited} invited` : ''}
      </p>
      {report.dryRun && report.counts.created + report.counts.updated > 0 && (
        <p className="text-muted-foreground">
          Nothing is written yet.
          {report.counts.failed ? ' Rows with errors are left out if you import now.' : ''}
        </p>
      )}
      {report.errors.length > 0 && (
        <ul className="max-h-60 space-y-1 overflow-y-auto text-xs">
          {report.errors.map((e) => (
            <li key={`${e.line}-${e.message}`}>
              <span className="font-mono text-muted-foreground">Line {e.line}:</span> {e.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Scheduled moves ──

interface Move {
  id: string;
  effectiveAt: string;
  reason: string;
  error: string | null;
  createdAt: string;
  trader: { id: string; platform: string; externalId: string; affiliate: { referralCode: string } | null };
  toAffiliate: { id: string; referralCode: string; user: { name: string | null } };
}

function Moves({ canManage }: { canManage: boolean }) {
  const [moves, setMoves] = useState<Move[] | null>(null);
  const load = useCallback(async () => {
    try {
      setMoves((await api<{ scheduled: Move[] }>('/api/admin/data/imports')).scheduled);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const cancel = async (id: string) => {
    try {
      await api(`/api/admin/data/reassignments/${id}`, { method: 'DELETE' });
      toast.success('Move cancelled');
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Trader moves waiting for their day</CardTitle>
        <CardDescription>
          Made with a “Move traders to another partner” import. Each is applied on its day; events from then
          on go to the new partner.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!moves ? (
          <Skeleton className="h-32" />
        ) : moves.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No moves scheduled.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>On</TableHead>
                  <TableHead>Trader</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Reason</TableHead>
                  {canManage && <TableHead className="text-right" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {moves.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="whitespace-nowrap text-sm">{dateOnly(m.effectiveAt)}</TableCell>
                    <TableCell>
                      <Link className="font-mono text-xs underline" href={`/admin/traders/${m.trader.id}`}>
                        {m.trader.externalId}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{m.trader.affiliate?.referralCode ?? '—'}</TableCell>
                    <TableCell className="text-sm">
                      {m.toAffiliate.user.name ?? ''} ({m.toAffiliate.referralCode})
                    </TableCell>
                    <TableCell className="max-w-64 text-sm">
                      {m.reason}
                      {m.error && (
                        <div className="text-xs text-destructive">Could not be applied: {m.error}</div>
                      )}
                    </TableCell>
                    {canManage && (
                      <TableCell className="text-right">
                        <Button size="sm" variant="outline" onClick={() => cancel(m.id)}>
                          Cancel
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
