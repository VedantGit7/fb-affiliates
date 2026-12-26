'use client';

/** The partners' Telegram bot (BEY-16): its token, on or off, and whether its messages reach us. */
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api-client';

interface Data {
  bot: { enabled: boolean; username: string } | null;
  connected: number;
  publicAddress: boolean;
  changedBot?: boolean;
}
const URL_ = '/api/admin/telegram-bot';

export function TelegramBot({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState(false);

  const show = useCallback((d: Data) => {
    setData(d);
    setEnabled(d.bot?.enabled ?? true);
    setToken('');
  }, []);
  useEffect(() => {
    api<Data>(URL_).then(show, (e) => toast.error((e as Error).message));
  }, [show]);

  async function run(what: string, fn: () => Promise<void>) {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (!data) return <Skeleton className="h-64" />;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Telegram bot for partners</CardTitle>
        <CardDescription className="max-w-prose">
          Partners connect it from their settings. It sends them the notifications they choose, and answers
          /balance, /today and /sales with what they see in the portal.
        </CardDescription>
      </CardHeader>
      <CardContent className="max-w-xl space-y-4">
        {data.bot ? (
          <p className="text-sm">
            <a
              href={`https://t.me/${data.bot.username}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium hover:underline"
            >
              @{data.bot.username}
            </a>{' '}
            is {data.bot.enabled ? 'on' : 'off'}.{' '}
            {data.connected === 1 ? '1 person has' : `${data.connected} people have`} connected it.
          </p>
        ) : (
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>In Telegram, write /newbot to @BotFather and choose a name.</li>
            <li>Copy the token it gives you and save it here.</li>
          </ol>
        )}
        {!data.publicAddress && (
          <p className="text-sm text-destructive">
            Telegram only reaches addresses that start with https://. This server’s address does not.
          </p>
        )}
        <fieldset disabled={!canManage} className="space-y-4">
          <div className="flex items-center gap-2">
            <Switch id="tg-on" checked={enabled} disabled={!canManage} onCheckedChange={setEnabled} />
            <Label htmlFor="tg-on">Bot is on</Label>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tg-token">Bot token</Label>
            <Input
              id="tg-token"
              type="password"
              autoComplete="off"
              value={token}
              placeholder={data.bot ? 'Saved. Enter a new one to replace it' : '123456789:AA…'}
              onChange={(e) => setToken(e.target.value)}
            />
            {data.bot && (
              <p className="text-xs text-muted-foreground">
                With a token of another bot, partners have to connect again.
              </p>
            )}
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!!busy || (!data.bot && !token.trim())}
                onClick={() =>
                  run('save', async () => {
                    const d = await api<Data>(URL_, { method: 'PUT', json: { enabled, token } });
                    show(d);
                    toast.success(`Saved. @${d.bot?.username} is ${d.bot?.enabled ? 'on' : 'off'}`);
                  })
                }
              >
                {busy === 'save' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
              </Button>
              {data.bot && (
                <>
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() =>
                      run('check', async () => {
                        const r = await api<{ ok: boolean; message: string }>(URL_, { method: 'POST' });
                        if (r.ok) toast.success(r.message, { duration: 10_000 });
                        else toast.error(r.message, { duration: 10_000 });
                      })
                    }
                  >
                    Check
                  </Button>
                  <Button variant="outline" disabled={!!busy} onClick={() => setRemoving(true)}>
                    Remove
                  </Button>
                </>
              )}
            </div>
          )}
        </fieldset>
      </CardContent>
      <Dialog open={removing} onOpenChange={setRemoving}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove the bot?</DialogTitle>
            <DialogDescription>
              {data.connected
                ? `${data.connected === 1 ? '1 person is' : `${data.connected} people are`} disconnected and gets nothing more in Telegram. `
                : ''}
              To pause it and keep the connections, switch it off instead.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(false)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() =>
                run('remove', async () => {
                  show(await api<Data>(URL_, { method: 'DELETE' }));
                  setRemoving(false);
                  toast.success('Bot removed');
                })
              }
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
