'use client';

/**
 * A partner's leads (LEAD-1): the offers they may send leads to, with the fields, rules and the
 * consent wording their visitors must agree to, how to send a lead with an API key, and the leads
 * they sent with emails and phones masked.
 */
import { msg } from '@fb/i18n';
import { countryNameIn } from '@fb/shared/countries';
import { Copy, KeyRound } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useT } from '@/components/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

interface Product {
  id: string;
  name: string;
  countries: string[];
  fields: { key: string; label: string; type: string; required: boolean; options?: string[] }[];
  duplicate: { match: string; days: number };
  partner_daily_cap: number | null;
  partner_monthly_cap: number | null;
}
interface Products {
  consent: { version: number; text: string } | null;
  consentMaxAgeHours: number;
  products: Product[];
}
interface Lead {
  id: string;
  partner_lead_id: string | null;
  created_at: string;
  offer_id: string;
  offer: string | null;
  state: string;
  refusal: string | null;
  refusal_note: string | null;
  country: string | null;
  email: string;
  phone: string;
  status: string | null;
  status_label: string | null;
}

const STATE: Record<string, string> = {
  REFUSED: msg('Refused'),
  WAITING: msg('Received'),
  QUEUED: msg('Waiting to be sent'),
  SENDING: msg('Being sent'),
  SENT: msg('Sent to the advertiser'),
  REJECTED: msg('Turned down by the advertiser'),
  FAILED: msg('Could not be sent'),
  UNCLEAR: msg('Being checked'),
  UNPLACED: msg('No advertiser took it'),
};
const DUPLICATE: Record<string, string> = {
  email: msg('the same email'),
  phone: msg('the same phone'),
  either: msg('the same email or phone'),
  both: msg('the same email and phone'),
};

/** Made-up values for the sample request */
const SAMPLE: Record<string, string> = { first_name: 'Ana', last_name: 'García', language: 'es' };

function sample(p: Product, consent: Products['consent']) {
  const fields = Object.fromEntries(
    p.fields
      .filter((f) => f.required)
      .map((f) => [
        f.key,
        f.type === 'email'
          ? 'ana@example.com'
          : f.type === 'phone'
            ? '+34600111222'
            : f.type === 'country'
              ? (p.countries[0] ?? 'ES')
              : (f.options?.[0] ?? SAMPLE[f.key] ?? '…'),
      ]),
  );
  return JSON.stringify(
    {
      offer_id: p.id,
      partner_lead_id: 'your-own-id-1',
      fields,
      consent: {
        given: true,
        at: `${new Date().toISOString().slice(0, 19)}Z`,
        version: consent?.version ?? 1,
      },
      sub1: 'campaign-a',
    },
    null,
    2,
  );
}

export default function PartnerLeadsPage() {
  const tr = useT();
  const [products, setProducts] = useState<Products | null>(null);
  const [leads, setLeads] = useState<{ total: number; leads: Lead[] } | null>(null);
  const [offer, setOffer] = useState('all');
  const [shown, setShown] = useState<string | null>(null);
  const load = useCallback(async () => {
    const q = offer === 'all' ? '' : `?offer=${encodeURIComponent(offer)}`;
    const [a, b] = await Promise.all([
      fetch('/api/affiliate/lead-products').catch(() => null),
      fetch(`/api/affiliate/leads${q}`).catch(() => null),
    ]);
    const pa = await a?.json().catch(() => ({}));
    const pb = await b?.json().catch(() => ({}));
    if (!a?.ok || !b?.ok) return toast.error(tr(pa?.error ?? pb?.error) || tr('Could not load your leads'));
    setProducts(pa);
    setLeads(pb);
    setShown((s) => s ?? pa.products[0]?.id ?? null);
  }, [offer, tr]);
  useEffect(() => {
    void load();
  }, [load]);

  const p = products?.products.find((x) => x.id === shown) ?? null;
  const request = p && products ? sample(p, products.consent) : '';

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold">{tr('Leads')}</h1>
        <p className="text-sm text-muted-foreground">
          {tr(
            'Send the people who asked to be contacted about an offer. We check each lead, keep it safe and pass it to the advertiser; here you see what became of it.',
          )}
        </p>
      </div>

      {!products ? (
        <Skeleton className="h-40 w-full" />
      ) : !products.products.length ? (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">
            {tr('No offer you may promote takes leads yet.')}
          </CardContent>
        </Card>
      ) : (
        <Card data-testid="lead-howto">
          <CardHeader>
            <CardTitle>{tr('How to send leads')}</CardTitle>
            <CardDescription>
              {tr('Send each lead from your server with an API key that has the leads:write scope.')}{' '}
              <Link href="/affiliate/api-keys" className="inline-flex items-center gap-1 underline">
                <KeyRound className="size-3" /> {tr('API keys')}
              </Link>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <div className="space-y-1">
              <h3 className="font-medium">{tr('Consent wording')}</h3>
              {products.consent ? (
                <>
                  <blockquote className="border-l-2 pl-3 whitespace-pre-wrap" data-testid="consent-text">
                    {products.consent.text}
                  </blockquote>
                  <p className="text-muted-foreground">
                    {tr(
                      'Show this wording next to your form. Send its version ({version}) and the time the visitor agreed, no more than {hours} hours before you send the lead.',
                      { version: products.consent.version, hours: products.consentMaxAgeHours },
                    )}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">
                  {tr('The program has not written its consent wording yet.')}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Select value={shown ?? ''} onValueChange={setShown}>
                <SelectTrigger aria-label={tr('Offer')} className="sm:w-80">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {products.products.map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {p && (
                <div className="space-y-3" data-testid="lead-product">
                  <dl className="grid gap-x-3 gap-y-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-muted-foreground">{tr('Countries')}</dt>
                    <dd>
                      {p.countries.length
                        ? p.countries.map((c) => countryNameIn(c, tr.locale)).join(', ')
                        : tr('Every country')}
                    </dd>
                    <dt className="text-muted-foreground">{tr('Duplicates')}</dt>
                    <dd>
                      {p.duplicate.match === 'off'
                        ? tr('Not checked')
                        : tr('Refused when we had {what} in the last {days} days', {
                            what: tr(DUPLICATE[p.duplicate.match] ?? p.duplicate.match),
                            days: p.duplicate.days,
                          })}
                    </dd>
                    {(p.partner_daily_cap != null || p.partner_monthly_cap != null) && (
                      <>
                        <dt className="text-muted-foreground">{tr('Your caps')}</dt>
                        <dd>
                          {[
                            p.partner_daily_cap != null && tr('{n} a day', { n: p.partner_daily_cap }),
                            p.partner_monthly_cap != null && tr('{n} a month', { n: p.partner_monthly_cap }),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </dd>
                      </>
                    )}
                  </dl>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-left text-muted-foreground">
                        <tr>
                          <th className="py-1 pr-3 font-medium">{tr('Field')}</th>
                          <th className="py-1 pr-3 font-medium">{tr('Send as')}</th>
                          <th className="py-1 font-medium" />
                        </tr>
                      </thead>
                      <tbody>
                        {p.fields.map((f) => (
                          <tr key={f.key} className="border-t">
                            <td className="py-1 pr-3">{f.label}</td>
                            <td className="py-1 pr-3 font-mono text-xs">{f.key}</td>
                            <td className="py-1">
                              {f.required ? <Badge variant="secondary">{tr('Required')}</Badge> : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-medium">
                        POST <span className="font-mono text-xs">/api/v1/partner/leads</span>
                      </h3>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          navigator.clipboard?.writeText(request).then(() => toast.success(tr('Copied')))
                        }
                      >
                        <Copy className="mr-1 size-4" /> {tr('Copy')}
                      </Button>
                    </div>
                    <pre
                      className="max-h-72 overflow-auto rounded bg-muted p-2 text-xs"
                      data-testid="lead-sample"
                    >
                      {request}
                    </pre>
                    <p className="text-muted-foreground">
                      {tr(
                        'Send the same partner_lead_id again if you lost our answer: you get the same lead back, never a second one. A refused lead answers 422 with the reason.',
                      )}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{tr('Your leads')}</CardTitle>
          <CardDescription>
            {tr('Emails and phones are partly hidden. Details are erased after a set time.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {products && products.products.length > 1 && (
            <Select value={offer} onValueChange={setOffer}>
              <SelectTrigger aria-label={tr('Offer')} className="sm:w-80">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{tr('Every offer')}</SelectItem>
                {products.products.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!leads ? (
            <Skeleton className="h-24 w-full" />
          ) : !leads.leads.length ? (
            <p className="text-sm text-muted-foreground">{tr('You have not sent any leads yet.')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="partner-leads">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">{tr('Received')}</th>
                    <th className="py-2 pr-3 font-medium">{tr('Lead')}</th>
                    <th className="py-2 font-medium">{tr('State')}</th>
                  </tr>
                </thead>
                <tbody>
                  {leads.leads.map((l) => (
                    <tr key={l.id} className="border-t" data-testid="partner-lead-row">
                      <td className="py-2 pr-3 align-top text-xs whitespace-nowrap">
                        <div>
                          {new Date(l.created_at).toLocaleDateString(tr.locale, { dateStyle: 'short' })}
                        </div>
                        <div className="text-muted-foreground">
                          {new Date(l.created_at).toLocaleTimeString(tr.locale, { timeStyle: 'short' })}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        <div className="font-mono text-xs break-all">{l.email || '—'}</div>
                        <div className="font-mono text-xs">{l.phone}</div>
                        <div className="text-xs text-muted-foreground">{l.offer}</div>
                      </td>
                      <td className="py-2 align-top">
                        <Badge
                          className="whitespace-normal text-left"
                          variant={
                            l.state === 'REFUSED' || l.state === 'REJECTED' || l.state === 'UNPLACED'
                              ? 'outline'
                              : 'secondary'
                          }
                        >
                          {tr(STATE[l.state] ?? l.state)}
                        </Badge>
                        {l.refusal_note && (
                          <div className="text-xs text-muted-foreground">{tr(l.refusal_note)}</div>
                        )}
                        {l.status_label && (
                          <div className="mt-1 text-xs">
                            {tr('Advertiser’s status')}: {l.status_label}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {products && products.products.length > 0 && <PartnerLeadReport />}
    </div>
  );
}

interface ReportRow {
  offer_id: string;
  offer: string;
  received: number;
  accepted: number;
  refused: number;
  duplicates: number;
  sent: number;
  turned_down: number;
  unplaced: number;
  sales: number;
  conversion: number | null;
}

/** The partner's own lead report (LEAD-5), per offer, for the last 30 days or the days they choose */
function PartnerLeadReport() {
  const tr = useT();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [r, setR] = useState<{ from: string; to: string; rows: ReportRow[] } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    void (async () => {
      const res = await fetch(`/api/affiliate/leads/report?${q}`).catch(() => null);
      const body = await res?.json().catch(() => ({}));
      if (!res?.ok) return toast.error(tr(body?.error) || tr('Could not load your lead report'));
      setR(body);
    })();
  }, [from, to, tr]);
  const cols: [keyof ReportRow, string][] = [
    ['received', msg('Sent to us')],
    ['accepted', msg('Taken')],
    ['refused', msg('Refused by us')],
    ['sent', msg('Sent on to the advertiser')],
    ['sales', msg('Sales')],
  ];
  return (
    <Card data-testid="partner-lead-report">
      <CardHeader>
        <CardTitle>{tr('Lead report')}</CardTitle>
        <CardDescription>
          {tr('What became of the leads you sent in the period, per offer.')}
          {r && ` ${r.from} – ${r.to}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <label className="space-y-1 text-sm">
            <span className="block text-muted-foreground">{tr('From')}</span>
            <input
              type="date"
              className="h-9 rounded-md border bg-transparent px-2"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="block text-muted-foreground">{tr('To')}</span>
            <input
              type="date"
              className="h-9 rounded-md border bg-transparent px-2"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
        </div>
        {!r ? (
          <Skeleton className="h-16 w-full" />
        ) : !r.rows.length ? (
          <p className="text-sm text-muted-foreground">{tr('No leads in this period.')}</p>
        ) : (
          <ul className="space-y-3">
            {r.rows.map((row) => (
              <li
                key={row.offer_id}
                className="space-y-2 rounded border p-3"
                data-testid="partner-lead-report-row"
              >
                <div className="font-medium">{row.offer}</div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-6">
                  {cols.map(([k, label]) => (
                    <div key={k}>
                      <dt className="text-xs text-muted-foreground">{tr(label)}</dt>
                      <dd className="tabular-nums">{row[k] as number}</dd>
                    </div>
                  ))}
                  <div>
                    <dt className="text-xs text-muted-foreground">{tr('Sales of sent leads')}</dt>
                    <dd className="tabular-nums">
                      {row.conversion == null ? '—' : `${(row.conversion * 100).toFixed(1)}%`}
                    </dd>
                  </div>
                </dl>
                <p className="text-xs text-muted-foreground">
                  {tr(
                    '{duplicates} duplicates, {turned_down} turned down by the advertiser, {unplaced} no advertiser took',
                    {
                      duplicates: row.duplicates,
                      turned_down: row.turned_down,
                      unplaced: row.unplaced,
                    },
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
