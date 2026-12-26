'use client';

/**
 * The public partner marketplace (MKP-1): the directory and a listing's page. Every text on a
 * card or page is staff's, in the visitor's language; the fixed words go through tr(). Filters
 * are a plain form, so they work before the page's scripts load and search engines can follow them.
 */
import { ArrowLeft, CheckCircle2, Clock, Globe2, Search } from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { BrandLockup } from '@/components/brand/logo';
import { useT } from '@/components/i18n';
import { LanguagePicker } from '@/components/language-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface Card_ {
  kind: 'brand' | 'offer';
  slug: string;
  title: string;
  summary: string;
  categories: string[];
  countries: string[] | null;
  picture: string | null;
}

function Shell({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
  const tr = useT();
  return (
    <div className="@container min-h-screen bg-linear-to-br from-background via-background to-muted">
      <header className="border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/partners" aria-label={tr('Partner marketplace')}>
            <BrandLockup height={32} />
          </Link>
          <nav className="flex flex-wrap items-center gap-2">
            <LanguagePicker className="text-muted-foreground" />
            {signedIn ? (
              <Button asChild size="sm">
                <Link href="/start">{tr('Go to your portal')}</Link>
              </Button>
            ) : (
              <>
                <Button asChild size="sm" variant="ghost">
                  <Link href="/login?next=/partners">{tr('Sign in')}</Link>
                </Button>
                <Button asChild size="sm">
                  <Link href="/register">{tr('Become a partner')}</Link>
                </Button>
              </>
            )}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">{children}</main>
    </div>
  );
}

/** Staff's text with its paragraphs and line breaks; never HTML */
function Paragraphs({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {text
        .split(/\n{2,}/)
        .filter((p) => p.trim())
        .map((p, i) => (
          <p key={i} className="whitespace-pre-line">
            {p}
          </p>
        ))}
    </div>
  );
}

const field =
  'h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function DirectoryView({
  data,
  cards,
  query,
  signedIn,
}: {
  data: {
    title: string;
    intro: string;
    picture: string | null;
    filters: string[];
    categories: { key: string; label: string }[];
  };
  cards: Card_[];
  query: { q: string; kind: string; category: string; country: string };
  signedIn: boolean;
}) {
  const tr = useT();
  const on = (f: string) => data.filters.includes(f);
  const label = new Map(data.categories.map((c) => [c.key, c.label]));
  const filtering = !!(query.q || query.kind || query.category || query.country);
  return (
    <Shell signedIn={signedIn}>
      <section className="grid items-center gap-6 @3xl:grid-cols-[3fr_2fr]">
        <div className="space-y-3">
          <h1 className="text-3xl font-semibold tracking-tight">{data.title || tr('Partner marketplace')}</h1>
          {data.intro && <Paragraphs text={data.intro} className="space-y-2 text-muted-foreground" />}
        </div>
        {data.picture && (
          <img src={data.picture} alt="" className="max-h-64 w-full rounded-xl object-cover" />
        )}
      </section>

      {data.filters.length > 0 && (
        <form
          method="get"
          action="/partners"
          className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4"
        >
          {on('search') && (
            <label className="min-w-48 flex-[2] space-y-1 text-sm">
              <span className="text-muted-foreground">{tr('Search')}</span>
              <input name="q" defaultValue={query.q} maxLength={80} className={field} type="search" />
            </label>
          )}
          {on('kind') && (
            <label className="min-w-36 flex-1 space-y-1 text-sm">
              <span className="text-muted-foreground">{tr('Show')}</span>
              <select name="kind" defaultValue={query.kind} className={field}>
                <option value="">{tr('Everything')}</option>
                <option value="brand">{tr('Brands')}</option>
                <option value="offer">{tr('Offers')}</option>
              </select>
            </label>
          )}
          {on('category') && data.categories.length > 0 && (
            <label className="min-w-36 flex-1 space-y-1 text-sm">
              <span className="text-muted-foreground">{tr('Category')}</span>
              <select name="category" defaultValue={query.category} className={field}>
                <option value="">{tr('All categories')}</option>
                {data.categories.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {on('country') && (
            <label className="min-w-36 flex-1 space-y-1 text-sm">
              <span className="text-muted-foreground">{tr('Your country (code)')}</span>
              <input
                name="country"
                defaultValue={query.country}
                maxLength={2}
                placeholder="ES"
                className={`${field} uppercase`}
              />
            </label>
          )}
          <div className="ml-auto flex items-end gap-2">
            {filtering && (
              <Button asChild variant="ghost">
                <Link href="/partners">{tr('Clear')}</Link>
              </Button>
            )}
            <Button type="submit">
              <Search className="size-4" />
              {tr('Find')}
            </Button>
          </div>
        </form>
      )}

      {cards.length === 0 ? (
        <p
          className="rounded-xl border bg-card p-8 text-center text-muted-foreground"
          data-testid="no-listings"
        >
          {filtering ? tr('Nothing matches these filters.') : tr('Nothing is listed yet.')}
        </p>
      ) : (
        <ul className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">
          {cards.map((c) => (
            <li key={c.slug} data-testid="listing-card" data-slug={c.slug}>
              <Link href={`/partners/${c.slug}`} className="block h-full">
                <Card className="h-full overflow-hidden transition-shadow hover:shadow-md">
                  {c.picture && <img src={c.picture} alt="" className="h-36 w-full object-cover" />}
                  <CardHeader className="space-y-2">
                    <div className="flex flex-wrap gap-1">
                      <Badge variant="secondary">{c.kind === 'brand' ? tr('Brand') : tr('Offer')}</Badge>
                      {c.categories.map((k) =>
                        label.has(k) ? (
                          <Badge key={k} variant="outline">
                            {label.get(k)}
                          </Badge>
                        ) : null,
                      )}
                    </div>
                    <CardTitle className="text-lg break-words">{c.title}</CardTitle>
                    {c.summary && <CardDescription className="break-words">{c.summary}</CardDescription>}
                  </CardHeader>
                  {c.countries && c.countries.length > 0 && (
                    <CardContent className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Globe2 className="size-3.5 shrink-0" />
                      <span className="truncate">{c.countries.join(', ')}</span>
                    </CardContent>
                  )}
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

export type ApplyState =
  | 'visitor'
  | 'not_partner'
  | 'waiting'
  | 'can_promote'
  | 'joined'
  | 'pending'
  | 'rejected'
  | 'can_apply'
  | 'answer_in_portal'
  | 'member'
  | 'can_join'
  | 'join_waiting';

function ApplyBox({ slug, state, brandName }: { slug: string; state: ApplyState; brandName: string | null }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null);
  const next = encodeURIComponent(`/partners/${slug}`);

  async function go() {
    setBusy(true);
    const res = await fetch(`/api/affiliate/marketplace/${slug}`, { method: 'POST' }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) return setDone({ ok: false, text: tr(d?.error) || tr('That did not work. Try again.') });
    if (d.joined === 'ACTIVE')
      setDone({ ok: true, text: tr('You joined {brand}.', { brand: brandName ?? '' }) });
    else if (d.joined === 'PENDING' || d.applied === 'PENDING')
      setDone({ ok: true, text: tr('Request sent. We will let you know the answer.') });
    else setDone({ ok: true, text: tr('You may promote this offer now: get your link in the portal.') });
  }

  const note = (icon: ReactNode, text: string, link?: { href: string; label: string }) => (
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-sm">
        {icon}
        <span>{text}</span>
      </p>
      {link && (
        <Button asChild className="w-full">
          <Link href={link.href}>{link.label}</Link>
        </Button>
      )}
    </div>
  );
  const ok = <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />;
  const wait = <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
  const offers = { href: '/affiliate/offers', label: tr('Open your offers') };

  if (done)
    return note(
      done.ok ? ok : wait,
      done.text,
      done.ok ? (brandName ? { href: '/affiliate', label: tr('Go to your portal') } : offers) : undefined,
    );
  switch (state) {
    case 'visitor':
      return (
        <div className="space-y-2">
          <Button asChild className="w-full">
            <Link href="/register">{tr('Become a partner')}</Link>
          </Button>
          <Button asChild variant="outline" className="w-full">
            <Link href={`/login?next=${next}`}>{tr('Already a partner? Sign in')}</Link>
          </Button>
        </div>
      );
    case 'not_partner':
      return note(wait, tr('You are signed in without a partner account here.'), {
        href: '/start',
        label: tr('Go to your portal'),
      });
    case 'waiting':
      return note(wait, tr('Your partner account is waiting for approval.'));
    case 'can_promote':
      return note(ok, tr('Every partner may promote this offer.'), offers);
    case 'joined':
      return note(ok, tr('You may promote this offer.'), offers);
    case 'pending':
      return note(wait, tr('Your request is waiting for an answer'));
    case 'join_waiting':
      return note(
        wait,
        tr('Your request to join {brand} is waiting for an answer.', { brand: brandName ?? '' }),
      );
    case 'member':
      return note(ok, tr('You are a partner of {brand}.', { brand: brandName ?? '' }), {
        href: '/affiliate',
        label: tr('Go to your portal'),
      });
    case 'answer_in_portal':
      return note(wait, tr('This offer asks a few questions first.'), {
        href: '/affiliate/offers',
        label: tr('Answer in the portal'),
      });
    default:
      return (
        <Button className="w-full" onClick={go} disabled={busy} data-testid="one-click">
          {state === 'can_join'
            ? tr('Join {brand} with one click', { brand: brandName ?? '' })
            : state === 'rejected'
              ? tr('Ask again with one click')
              : tr('Apply with one click')}
        </Button>
      );
  }
}

export function ListingView({
  listing,
  categories,
  brandName,
  state,
  signedIn,
}: {
  listing: Card_ & { body: string };
  categories: string[];
  brandName: string | null;
  state: ApplyState;
  signedIn: boolean;
}) {
  const tr = useT();
  return (
    <Shell signedIn={signedIn}>
      <Link
        href="/partners"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      >
        <ArrowLeft className="size-4" />
        {tr('All listings')}
      </Link>
      <article className="grid gap-6 @3xl:grid-cols-[2fr_1fr]">
        <div className="min-w-0 space-y-4">
          {listing.picture && (
            <img src={listing.picture} alt="" className="max-h-80 w-full rounded-xl object-cover" />
          )}
          <div className="flex flex-wrap gap-1">
            <Badge variant="secondary">{listing.kind === 'brand' ? tr('Brand') : tr('Offer')}</Badge>
            {categories.map((c) => (
              <Badge key={c} variant="outline">
                {c}
              </Badge>
            ))}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight break-words">{listing.title}</h1>
          {listing.summary && <p className="text-lg text-muted-foreground break-words">{listing.summary}</p>}
          {listing.body && <Paragraphs text={listing.body} className="space-y-3 break-words" />}
        </div>
        <aside className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {listing.kind === 'brand' ? tr('Join this brand') : tr('Promote this offer')}
              </CardTitle>
            </CardHeader>
            <CardContent data-testid="apply-box">
              <ApplyBox slug={listing.slug} state={state} brandName={brandName} />
            </CardContent>
          </Card>
          {listing.countries && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('Countries')}</CardTitle>
                <CardDescription>
                  {listing.countries.length ? listing.countries.join(', ') : tr('Every country')}
                </CardDescription>
              </CardHeader>
            </Card>
          )}
        </aside>
      </article>
    </Shell>
  );
}
