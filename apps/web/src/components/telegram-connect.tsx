'use client';

import { MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
/** Connecting the partners' Telegram bot (BEY-16): opens the bot with a code that works once. */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api-client';

export interface TelegramState {
  bot: string;
  connected: { username: string | null; since: string } | null;
}

export function TelegramConnect({ state, reload }: { state: TelegramState; reload: () => Promise<void> }) {
  const tr = useT();
  const [link, setLink] = useState<{ url: string; minutes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { connected } = state;

  // They press Start in Telegram; this page finds out by asking
  useEffect(() => {
    if (!link || connected) return;
    const until = Date.now() + link.minutes * 60_000;
    const timer = setInterval(() => {
      if (Date.now() > until) setLink(null);
      else void reload();
    }, 3000);
    return () => clearInterval(timer);
  }, [link, connected, reload]);
  useEffect(() => {
    if (connected) setLink(null);
  }, [connected]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-medium">{tr('Telegram')}</span>
        </div>
        {connected ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await api('/api/notifications/telegram', { method: 'DELETE' });
                await reload();
                toast.success(tr('Telegram disconnected'));
              })
            }
          >
            {tr('Disconnect')}
          </Button>
        ) : (
          !link && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                run(async () => setLink(await api('/api/notifications/telegram', { method: 'POST' })))
              }
            >
              {tr('Connect Telegram')}
            </Button>
          )
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {connected
          ? tr('Connected{username} since {since}. Write /help to @{bot} to see what it answers.', {
              username: connected.username ? ` to @${connected.username}` : '',
              since: new Date(connected.since).toLocaleDateString(tr.dates),
              bot: state.bot,
            })
          : tr(
              'Get your notifications from @{bot}, and ask it for your balance, today’s numbers and latest commissions.',
              { bot: state.bot },
            )}
      </p>
      {link && !connected && (
        <div className="space-y-2 text-sm" role="status">
          <p>
            {tr.rich(
              'Open the bot and press <b>Start</b>. The link works once, for {minutes} minutes, and connects whoever opens it: do not share it.',
              { b: (c) => <strong>{c}</strong>, minutes: link.minutes },
            )}
          </p>
          <Button size="sm" asChild>
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              {tr('Open @{bot}', { bot: state.bot })}
            </a>
          </Button>
        </div>
      )}
    </div>
  );
}
