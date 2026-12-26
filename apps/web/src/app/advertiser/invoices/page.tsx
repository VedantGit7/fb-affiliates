'use client';

/** The advertiser's invoices (NET-6): what was billed, what it paid, what is open, and the PDFs. */
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { money } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Invoice {
  id: string;
  number: string;
  status: 'ISSUED' | 'PAID' | 'VOID';
  currency: string;
  periodFrom: string;
  periodTo: string;
  issuedAt: string;
  dueAt: string;
  totalCents: number;
  paidCents: number;
  openCents: number;
  overdue: boolean;
}

const date = (d: string) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC' });

export default function AdvertiserInvoices() {
  const [data, setData] = useState<{ invoices: Invoice[]; openCents: number } | null>(null);
  useEffect(() => {
    fetch('/api/advertiser/invoices')
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? 'Could not load your invoices');
        setData(body);
      })
      .catch((e) => toast.error((e as Error).message));
  }, []);
  if (!data) return <Skeleton className="h-64 w-full" />;
  const currency = data.invoices[0]?.currency ?? 'USD';
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Invoices</h1>
        <p className="text-sm text-muted-foreground">
          What you were billed for your offers’ results, what you paid and what is open.
        </p>
      </div>
      <Card>
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">Open in all</p>
          <p className="text-2xl font-semibold" data-testid="advertiser-open">
            {money(data.openCents, currency)}
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Your invoices</CardTitle>
          <CardDescription>Download any invoice as a PDF.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.invoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices yet.</p>
          ) : (
            <Table data-testid="advertiser-invoices">
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Open</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.invoices.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="whitespace-nowrap font-medium">
                      {i.number}
                      <div>
                        <Badge
                          variant={i.status === 'PAID' ? 'default' : i.overdue ? 'destructive' : 'secondary'}
                          className="mt-1"
                        >
                          {i.status === 'PAID'
                            ? 'Paid'
                            : i.status === 'VOID'
                              ? 'Cancelled'
                              : i.overdue
                                ? 'Overdue'
                                : 'Open'}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {date(i.periodFrom)} – {date(i.periodTo)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {i.status === 'VOID' ? '—' : date(i.dueAt)}
                    </TableCell>
                    <TableCell className="text-right">{money(i.totalCents, i.currency)}</TableCell>
                    <TableCell className="text-right">{money(i.paidCents, i.currency)}</TableCell>
                    <TableCell className="text-right">{money(i.openCents, i.currency)}</TableCell>
                    <TableCell>
                      <Button asChild variant="ghost" size="icon" aria-label={`Download ${i.number}`}>
                        <a href={`/api/advertiser/invoices/${i.id}`}>
                          <Download className="h-4 w-4" />
                        </a>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
