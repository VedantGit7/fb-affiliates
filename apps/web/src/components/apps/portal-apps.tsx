'use client';

/**
 * Third-party apps in the browser (SPEC APP-1): outside scripts on the chosen pages only, guided
 * tours, and the help chatbot. Used by the partner portal and, without outside scripts, the back
 * office.
 *
 * A page is loaded with the content security policy for the apps that run on it. When the person
 * moves to a page where a different set of outside scripts would run (or none, like payouts), the
 * page is loaded again instead of shown with scripts that should not be there.
 */
import { msg } from '@fb/i18n';
import { CircleHelp, Loader2, Send, X } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';

interface ScriptToLoad {
  app: 'crisp' | 'intercom' | 'gtm';
  src: string;
  pages: string[];
  init: Record<string, unknown>;
}
interface TourView {
  key: string;
  name: string;
  version: number;
  seen: boolean;
  steps: { page: string; target: string; title: string; text: string }[];
}
export interface AppsNotice {
  chat: { provider: 'crisp' | 'intercom'; identify: boolean } | null;
  gtm: { sendPartner: boolean } | null;
  crm: { fields: string[] } | null;
  tours: boolean;
  chatbot: boolean;
}
export interface AppsConfig {
  live: boolean;
  scripts: ScriptToLoad[];
  tours: TourView[];
  chatbot: {
    welcome: string;
    dailyLimit: number;
    used: number;
    articles: { key: string; title: string; body: string }[];
  } | null;
  notice?: AppsNotice;
}

const BLOCKED = [
  '/admin',
  '/account',
  '/api',
  '/affiliate/payouts',
  '/affiliate/settings',
  '/affiliate/compliance',
  '/affiliate/api-keys',
  '/affiliate/postbacks',
  '/affiliate/team',
];
const blocked = (p: string) => BLOCKED.some((b) => p === b || p.startsWith(`${b}/`));
const onPage = (p: string, pages: readonly string[]) =>
  pages.some((x) => (x === '/affiliate' ? p === x : p === x || p.startsWith(`${x}/`)));
/** Which outside scripts run on a page: a page with another set is loaded again */
const zoneOf = (c: AppsConfig | null, p: string) =>
  !c || blocked(p)
    ? ''
    : c.scripts
        .filter((s) => onPage(p, s.pages))
        .map((s) => s.app)
        .sort()
        .join(',');

type W = Window & Record<string, unknown> & { __fbOutside?: string };

function loadScripts(c: AppsConfig, zone: string) {
  const w = window as unknown as W;
  if (!zone || w.__fbOutside) return;
  w.__fbOutside = zone;
  for (const s of c.scripts.filter((x) => zone.split(',').includes(x.app))) {
    for (const [k, v] of Object.entries(s.init)) {
      if (k === 'dataLayer' && Array.isArray(w.dataLayer))
        (w.dataLayer as unknown[]).push(...(v as unknown[]));
      else w[k] = v;
    }
    const el = document.createElement('script');
    el.src = s.src;
    el.async = true;
    el.dataset.app = s.app;
    document.head.appendChild(el);
  }
}

interface Ctx {
  config: AppsConfig | null;
  base: string;
  /** Hides the page while it is loaded again (see above) */
  leaving: boolean;
  startTour: (key: string) => void;
  setConfig: (c: AppsConfig) => void;
}
const AppsContext = createContext<Ctx>({
  config: null,
  base: '',
  leaving: false,
  startTour: () => {},
  setConfig: () => {},
});
export const useApps = () => useContext(AppsContext);

const TOUR_KEY = 'fb-tour';

export function AppsProvider({ base, children }: { base: string; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [config, setConfig] = useState<AppsConfig | null>(null);
  const firstPath = useRef(pathname);
  const docZone = useRef<string | null>(null);
  const [tour, setTour] = useState<{ t: TourView; step: number } | null>(null);
  const autoStarted = useRef(false);

  useEffect(() => {
    let off = false;
    fetch(base, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((c: AppsConfig | null) => {
        if (off || !c) return;
        // The page was loaded for the first path; outside scripts start only if they belong there
        docZone.current = zoneOf(c, firstPath.current);
        if (firstPath.current === window.location.pathname) loadScripts(c, docZone.current);
        setConfig(c);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [base]);

  const zone = zoneOf(config, pathname);
  const leaving = docZone.current !== null && zone !== docZone.current;
  useEffect(() => {
    if (leaving) window.location.reload();
  }, [leaving]);

  // A tour goes on after the page was loaded again; else the first one not seen starts where it begins
  useEffect(() => {
    if (!config || leaving || autoStarted.current) return;
    autoStarted.current = true;
    try {
      const kept = JSON.parse(sessionStorage.getItem(TOUR_KEY) ?? 'null') as {
        key: string;
        step: number;
      } | null;
      const t = kept && config.tours.find((x) => x.key === kept.key);
      if (t && kept && t.steps[kept.step]) {
        setTour({ t, step: kept.step });
        return;
      }
    } catch {
      /* nothing kept */
    }
    sessionStorage.removeItem(TOUR_KEY);
    const next = config.tours.find((t) => !t.seen && t.steps[0]?.page === pathname);
    if (next) setTour({ t: next, step: 0 });
  }, [config, leaving, pathname]);

  const startTour = useCallback(
    (key: string) => {
      const t = config?.tours.find((x) => x.key === key);
      if (!t) return;
      setTour({ t, step: 0 });
      if (t.steps[0] && t.steps[0].page !== pathname) router.push(t.steps[0].page);
    },
    [config, pathname, router],
  );

  // Kept for the tab, so a tour goes on when the page is loaded again; only once it was read back
  useEffect(() => {
    if (!autoStarted.current) return;
    if (tour) sessionStorage.setItem(TOUR_KEY, JSON.stringify({ key: tour.t.key, step: tour.step }));
    else sessionStorage.removeItem(TOUR_KEY);
  }, [tour]);

  const finish = (status: 'done' | 'skipped') => {
    if (!tour) return;
    const { t } = tour;
    setTour(null);
    setConfig((c) => c && { ...c, tours: c.tours.map((x) => (x.key === t.key ? { ...x, seen: true } : x)) });
    fetch(`${base}/tours/${encodeURIComponent(t.key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: t.version, status }),
    }).catch(() => {});
  };
  const go = (step: number) => {
    if (!tour) return;
    const s = tour.t.steps[step];
    if (!s) return;
    setTour({ ...tour, step });
    if (s.page !== pathname) router.push(s.page);
  };

  return (
    <AppsContext.Provider value={{ config, base, leaving, startTour, setConfig }}>
      {children}
      {tour && !leaving && tour.t.steps[tour.step]?.page === pathname && (
        <TourStepView
          tour={tour.t}
          step={tour.step}
          onBack={() => go(tour.step - 1)}
          onNext={() => (tour.step + 1 < tour.t.steps.length ? go(tour.step + 1) : finish('done'))}
          onSkip={() => finish('skipped')}
        />
      )}
    </AppsContext.Provider>
  );
}

/** The page itself, hidden while it is loaded again for another set of outside scripts */
export function AppsGate({ children }: { children: ReactNode }) {
  const { leaving } = useApps();
  const tr = useT();
  if (leaving)
    return (
      <div
        className="flex h-40 items-center justify-center text-sm text-muted-foreground"
        data-testid="apps-leaving"
      >
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        {tr('Loading…')}
      </div>
    );
  return <>{children}</>;
}

// ─── A tour step ──────────────────────────────────────────────────────

function TourStepView({
  tour,
  step,
  onBack,
  onNext,
  onSkip,
}: {
  tour: TourView;
  step: number;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
}) {
  const tr = useT();
  const s = tour.steps[step];
  const [rect, setRect] = useState<DOMRect | null>(null);
  const next = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    setRect(null);
    if (!s?.target) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const find = () => {
      let el: Element | null = null;
      try {
        el = document.querySelector(s.target);
      } catch {
        el = null;
      }
      const r = el?.getBoundingClientRect();
      if (el && r && r.width > 0 && r.height > 0) {
        el.scrollIntoView({ block: 'nearest' });
        setRect(el.getBoundingClientRect());
      } else if (++tries < 20) timer = setTimeout(find, 150);
    };
    find();
    const onResize = () => find();
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, [s?.target]);
  useEffect(() => {
    next.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onSkip();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSkip]);
  if (!s) return null;
  const vw = typeof window === 'undefined' ? 1024 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 768 : window.innerHeight;
  const width = Math.min(320, vw - 16);
  let style: React.CSSProperties = { width, left: (vw - width) / 2, top: Math.max(16, vh / 2 - 100) };
  if (rect) {
    const right = rect.right + 16;
    if (right + width < vw - 8)
      style = { width, left: right, top: Math.max(8, Math.min(rect.top, vh - 220)) };
    else {
      const left = Math.max(8, Math.min(rect.left, vw - width - 8));
      style =
        rect.bottom + 230 < vh
          ? { width, left, top: rect.bottom + 12 }
          : { width, left, top: Math.max(8, rect.top - 230) };
    }
  }
  return (
    <div className="fixed inset-0 z-[60]" data-testid="tour">
      {rect ? (
        <div
          className="pointer-events-none fixed rounded-md ring-2 ring-primary"
          style={{
            left: rect.left - 4,
            top: rect.top - 4,
            width: rect.width + 8,
            height: rect.height + 8,
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.45)',
          }}
        />
      ) : (
        <div className="fixed inset-0 bg-black/45" />
      )}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        className="fixed space-y-3 rounded-lg border bg-background p-4 shadow-lg"
        style={style}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id="tour-title" className="font-semibold">
            {s.title}
          </h2>
          <button
            type="button"
            onClick={onSkip}
            aria-label={tr('Skip tour')}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="whitespace-pre-line text-sm">{s.text}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {tr('Step {n} of {total}', { n: step + 1, total: tour.steps.length })}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={onSkip}>
              {tr('Skip tour')}
            </Button>
            {step > 0 && (
              <Button variant="outline" size="sm" onClick={onBack}>
                {tr('Back')}
              </Button>
            )}
            <Button size="sm" ref={next} onClick={onNext} data-testid="tour-next">
              {step + 1 < tour.steps.length ? tr('Next') : tr('Done')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Help: the chatbot, the help texts and the tours ──────────────────

interface Asked {
  q: string;
  a: string | null;
  known?: boolean;
  sources?: { key: string; title: string; body: string }[];
  error?: string;
}

export function HelpButton() {
  const { config, base, startTour, setConfig } = useApps();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState<Asked[]>([]);
  const [busy, setBusy] = useState(false);
  if (!config || (!config.chatbot && !config.tours.length)) return null;
  const bot = config.chatbot;
  const left = bot ? Math.max(0, bot.dailyLimit - bot.used) : 0;
  const ask = async () => {
    const question = q.trim();
    if (question.length < 3 || busy || !bot) return;
    setBusy(true);
    setQ('');
    setAsked((a) => [...a, { q: question, a: null }]);
    try {
      const r = await fetch(`${base}/help`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      const j = (await r.json().catch(() => ({}))) as {
        answer?: string;
        known?: boolean;
        sources?: Asked['sources'];
        error?: string;
      };
      setAsked((a) =>
        a.map((x, i) =>
          i === a.length - 1
            ? r.ok
              ? { ...x, a: j.answer ?? '', known: j.known, sources: j.sources }
              : { ...x, a: '', error: j.error ? tr(j.error) : tr(msg('Something went wrong')) }
            : x,
        ),
      );
      if (r.ok || r.status === 429)
        setConfig({ ...config, chatbot: { ...bot, used: r.status === 429 ? bot.dailyLimit : bot.used + 1 } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="help-open">
        <CircleHelp className="h-4 w-4 sm:mr-1" />
        <span className="hidden sm:inline">{tr('Help')}</span>
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md"
          data-testid="help-panel"
        >
          <SheetHeader>
            <SheetTitle>{tr('Help')}</SheetTitle>
            <SheetDescription>{bot?.welcome || tr('Guided tours of this portal.')}</SheetDescription>
          </SheetHeader>
          {bot && (
            <div className="space-y-3 px-4">
              {asked.map((x, i) => (
                <div key={i} className="space-y-2 text-sm">
                  <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-primary px-3 py-2 text-primary-foreground">
                    {x.q}
                  </p>
                  <div
                    className="max-w-[90%] space-y-2 rounded-lg bg-muted px-3 py-2"
                    data-testid="help-answer"
                  >
                    {x.a === null ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : x.error ? (
                      <p className="text-destructive">{x.error}</p>
                    ) : (
                      <p className="whitespace-pre-line">{x.a}</p>
                    )}
                    {x.sources && x.sources.length > 0 && (
                      <div className="space-y-1 border-t pt-2 text-xs">
                        <p className="text-muted-foreground">{tr('From our help texts:')}</p>
                        {x.sources.map((s) => (
                          <details key={s.key}>
                            <summary className="cursor-pointer">{s.title}</summary>
                            <p className="mt-1 whitespace-pre-line">{s.body}</p>
                          </details>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  ask();
                }}
              >
                <Input
                  value={q}
                  maxLength={500}
                  aria-label={tr('Your question')}
                  placeholder={tr('Ask a question')}
                  disabled={busy || left === 0}
                  onChange={(e) => setQ(e.target.value)}
                  data-testid="help-question"
                />
                <Button
                  type="submit"
                  size="icon"
                  disabled={busy || left === 0 || q.trim().length < 3}
                  aria-label={tr('Ask')}
                >
                  <Send className="h-4 w-4" />
                </Button>
              </form>
              <p className="text-xs text-muted-foreground">
                {left === 0
                  ? tr('No questions left today.')
                  : tr('{n} questions left today. Answers come only from our help texts.', { n: left })}
              </p>
              {bot.articles.length > 0 && (
                <div className="space-y-1">
                  <p className="text-sm font-medium">{tr('Help texts')}</p>
                  <ul className="space-y-1 text-sm">
                    {bot.articles.map((a) => (
                      <li key={a.key}>
                        <details>
                          <summary className="cursor-pointer text-primary">{a.title}</summary>
                          <p className="mt-1 whitespace-pre-line text-muted-foreground">{a.body}</p>
                        </details>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          {config.tours.length > 0 && (
            <div className="space-y-2 px-4 pb-4">
              <p className="text-sm font-medium">{tr('Guided tours')}</p>
              {config.tours.map((t) => (
                <Button
                  key={t.key}
                  variant="outline"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => {
                    setOpen(false);
                    startTour(t.key);
                  }}
                >
                  {t.seen
                    ? tr('Show “{name}” again', { name: t.steps[0]?.title || t.name })
                    : tr('Start “{name}”', { name: t.steps[0]?.title || t.name })}
                </Button>
              ))}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
