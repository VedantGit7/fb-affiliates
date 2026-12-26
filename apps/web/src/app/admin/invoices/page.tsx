'use client';

/**
 * Self-billing invoices (FIN-7, P2 step 2.7). The system issues one in the partner's name when their
 * payment is sent, and cancels and replaces it if a paid transfer bounces. Staff find and download
 * them here and keep the company details printed on them (invoices.manage).
 */
import { Download, Loader2, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';

interface InvoiceRow {
  id: string;
  number: string;
  status: 'ISSUED' | 'CANCELLED';
  currency: string;
  amountCents: number;
  feeCents: number;
  period: string;
  issuedAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  supplierName: string;
  affiliate: { id: string; code: string; name: string };
}

interface Company {
  legalName: string;
  address: string;
  registrationNumber: string;
  taxId: string;
  email: string;
  note: string;
}

const ALL = '__all';
const money = (cents: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString() : '—');

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export default function InvoicesPage() {
  const { user } = useAuth();
  const canManage = (user?.permissions ?? []).includes('invoices.manage');
  const [rows, setRows] = useState<InvoiceRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [next, setNext] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(ALL);

  const load = useCallback(
    async (cursor?: string) => {
      const qs = new URLSearchParams({
        ...(query && { q: query }),
        ...(status !== ALL && { status }),
        ...(cursor && { cursor }),
      });
      try {
        const r = await api<{ invoices: InvoiceRow[]; total: number; nextCursor: string | null }>(
          `/api/admin/invoices?${qs}`,
        );
        setRows((old) => (cursor ? [...(old ?? []), ...r.invoices] : r.invoices));
        setTotal(r.total);
        setNext(r.nextCursor);
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
    [query, status],
  );
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Invoices</h1>
        <p className="text-sm text-muted-foreground">
          Self-billing invoices: issued in each partner&apos;s name when their payment is sent, numbered
          without gaps per year. A bounced transfer cancels the invoice and a new one is issued for what
          stayed paid.
        </p>
      </div>

      <CompanyCard canManage={canManage} />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="min-w-60 flex-1">
            <CardTitle>Issued invoices</CardTitle>
            <CardDescription>{rows ? `${total} invoice${total === 1 ? '' : 's'}` : ' '}</CardDescription>
          </div>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(q.trim());
            }}
          >
            <div className="relative">
              <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden />
              <Input
                className="w-64 pl-8"
                placeholder="Number, partner, code or email"
                aria-label="Search invoices"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-36" aria-label="Status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All</SelectItem>
                <SelectItem value="ISSUED">Issued</SelectItem>
                <SelectItem value="CANCELLED">Cancelled</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
        </CardHeader>
        <CardContent>
          {!rows ? (
            <Skeleton className="h-24 w-full" />
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {query || status !== ALL
                ? 'No invoice matches.'
                : 'No invoices yet. One is issued when a payment is sent.'}
            </p>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Number</TableHead>
                    <TableHead>Partner</TableHead>
                    <TableHead>Period</TableHead>
                    <TableHead>Issued</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">PDF</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((i) => (
                    <TableRow key={i.id}>
                      <TableCell className="whitespace-nowrap font-mono text-sm">{i.number}</TableCell>
                      <TableCell>
                        <a
                          href={`/admin/affiliates/${i.affiliate.id}`}
                          className="font-medium hover:underline"
                        >
                          {i.supplierName}
                        </a>
                        <div className="text-xs text-muted-foreground">{i.affiliate.code}</div>
                      </TableCell>
                      <TableCell className="text-sm">{i.period}</TableCell>
                      <TableCell className="text-sm">{date(i.issuedAt)}</TableCell>
                      <TableCell className="text-right">{money(i.amountCents, i.currency)}</TableCell>
                      <TableCell>
                        {i.status === 'ISSUED' ? (
                          <Badge className="bg-green-100 text-green-800">Issued</Badge>
                        ) : (
                          <>
                            <Badge className="bg-gray-100 text-gray-600">Cancelled</Badge>
                            <div className="max-w-48 text-xs text-muted-foreground">
                              {date(i.cancelledAt)}: {i.cancelReason}
                            </div>
                          </>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant="ghost" asChild>
                          <a href={`/api/admin/invoices/${i.id}`} aria-label={`Download ${i.number}`}>
                            <Download className="size-4" aria-hidden />
                          </a>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {next && (
                <Button variant="outline" className="mt-4" onClick={() => load(next)}>
                  Show more
                </Button>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const FIELDS: { key: keyof Company; label: string; help?: string; long?: boolean }[] = [
  { key: 'legalName', label: 'Legal name' },
  { key: 'registrationNumber', label: 'Registration number' },
  { key: 'address', label: 'Registered address', long: true },
  { key: 'taxId', label: 'Tax ID or VAT number', help: 'Leave empty if the company has none' },
  { key: 'email', label: 'Finance email', help: 'Printed for partners with questions' },
  {
    key: 'note',
    label: 'Note under the totals',
    help: 'For example the self-billing agreement or VAT wording from your adviser',
    long: true,
  },
];

/** The company's legal details, copied onto each invoice when it is issued. */
function CompanyCard({ canManage }: { canManage: boolean }) {
  const [c, setC] = useState<Company | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ company: Company; missing: string[] }>('/api/admin/invoices/settings')
      .then((r) => {
        setC(r.company);
        setMissing(r.missing);
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);

  async function save() {
    if (!c) return;
    setSaving(true);
    try {
      const r = await api<{ company: Company; missing: string[] }>('/api/admin/invoices/settings', {
        method: 'PUT',
        json: c,
      });
      setC(r.company);
      setMissing(r.missing);
      toast.success('Company details saved. New invoices use them.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Company details on invoices</CardTitle>
        <CardDescription>
          Funded Beyond appears as the customer on every self-billing invoice. Changes apply to invoices
          issued from now on.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {missing.length > 0 && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Add the company&apos;s {missing.join(' and ')} before relying on these invoices.
          </p>
        )}
        {!c ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <div key={f.key} className={`space-y-1 ${f.long ? 'sm:col-span-2' : ''}`}>
                <Label htmlFor={`company-${f.key}`}>{f.label}</Label>
                {f.long ? (
                  <Textarea
                    id={`company-${f.key}`}
                    rows={2}
                    disabled={!canManage}
                    value={c[f.key]}
                    onChange={(e) => setC({ ...c, [f.key]: e.target.value })}
                  />
                ) : (
                  <Input
                    id={`company-${f.key}`}
                    type={f.key === 'email' ? 'email' : 'text'}
                    disabled={!canManage}
                    value={c[f.key]}
                    onChange={(e) => setC({ ...c, [f.key]: e.target.value })}
                  />
                )}
                {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
              </div>
            ))}
          </div>
        )}
        {canManage && c && (
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save company details
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
