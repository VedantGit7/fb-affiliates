/**
 * Telling staff by itself that something stopped (BEY-22). Once a minute the worker and the web app
 * both compare System health with the open incidents, so either notices when the other stops:
 *
 * - something bad without an open incident opens one and tells the staff who may see System health
 *   (the bell, push, email, and the Slack and Discord channels that want it);
 * - while it lasts they are reminded once a day, and told again if it gets worse;
 * - when it works again the incident is closed and they are told that too.
 *
 * A partial unique index allows one open incident per thing, so two programs never tell twice.
 * When the database itself is away nothing can be read or queued: the web app then writes straight
 * to the last known people and channels (startWatch).
 */
import type { AlertChannel, PrismaClient, SystemIncident } from '@fb/db';
import {
  appUrl,
  deliverDueAlerts,
  deliverDuePushes,
  deliverEmail,
  notifyStaff,
  queueEmail,
  renderTemplate,
  sendChatMessage,
  sendMail,
  staffToNotify,
} from '@fb/mail';
import { notificationSettings } from '@fb/shared/notifications';
import { gauge, logger } from '@fb/telemetry';
import { ago, type HealthItem, isBad, type SystemHealth, systemHealth } from './health';

const log = logger('health');
const DAY = 86_400_000;
/** The programs of one installation do not all start in the same minute */
export const SETTLE_MS = 5 * 60_000;

type Env = Record<string, string | undefined>;
export interface WatchOptions {
  now?: Date;
  env?: Env;
  fetch?: typeof fetch;
  /** This program just started: close incidents, but open none yet */
  settling?: boolean;
  /** Instead of reading the state (tests) */
  health?: SystemHealth;
  /** Only things whose key starts with one of these (tests) */
  only?: string[];
  /** Instead of the mail server, while the database is away (tests) */
  sendMail?: typeof sendMail;
}

export interface WatchResult {
  opened: string[];
  reminded: string[];
  resolved: string[];
}

type Notice = { title: string; body: string; state: 'opened' | 'lasting' | 'resolved' };

/** Who gets the emails: staff who may see System health and did not turn these alerts off. */
async function recipients(prisma: PrismaClient): Promise<{ id: string; name: string; email: string }[]> {
  const ids = await staffToNotify(prisma, 'system.view', null);
  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, notificationSettings: true },
  });
  return users.filter((u) => notificationSettings(u.notificationSettings).inApp.system);
}

async function tell(
  prisma: PrismaClient,
  incident: SystemIncident,
  n: Notice,
  opts: WatchOptions,
  now: Date,
) {
  const key = `incident:${incident.id}:${n.state}:${now.toISOString().slice(0, n.state === 'lasting' ? 13 : 10)}`;
  try {
    await notifyStaff(prisma, {
      permission: 'system.view',
      affiliateId: null,
      category: 'system',
      kind: `system.${n.state}`,
      title: n.title,
      body: n.body,
      url: '/admin/system',
      dedupeKey: key,
      now,
    });
    for (const u of await recipients(prisma)) {
      const id = await queueEmail(prisma, {
        kind: 'system_alert',
        to: u.email,
        userId: u.id,
        data: { name: u.name, title: n.title, detail: n.body, resolved: n.state === 'resolved' },
        dedupeKey: `${key}:${u.id}`,
        now,
      });
      // Sent from here at once: the worker, which sends the others, may be what stopped
      if (id)
        await deliverEmail(prisma, id, { now }).catch((e) => log.warn('an alert email is queued only', e));
    }
    const env = opts.env ?? process.env;
    if (env.CHAT_ALERTS !== 'off') await deliverDueAlerts(prisma, { now, fetch: opts.fetch, env });
    if (env.WEB_PUSH !== 'off') await deliverDuePushes(prisma, { now, fetch: opts.fetch });
  } catch (e) {
    log.error('staff could not be told about an incident', e, { incident: incident.key });
  }
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Tracker: Stopped answering", "Does the money add up? The check found 2 differences" */
const titled = (label: string, text: string) =>
  `${label}${label.endsWith('?') ? '' : ':'} ${text}`.slice(0, 200);
const titleOf = (i: Pick<HealthItem, 'label' | 'summary'>) => titled(i.label, i.summary);

export async function watchSystem(prisma: PrismaClient, opts: WatchOptions = {}): Promise<WatchResult> {
  const now = opts.now ?? new Date();
  const out: WatchResult = { opened: [], reminded: [], resolved: [] };
  const health = opts.health ?? (await systemHealth(prisma, { now, env: opts.env }));
  const mine = (key: string) => !opts.only || opts.only.some((k) => key.startsWith(k));
  const items = health.items.filter((i) => mine(i.key));
  for (const i of items) {
    gauge('system.part.ok', isBad(i) ? 0 : 1, { part: i.key.split(':').slice(0, 2).join(':') });
    if (i.waiting != null) gauge('queue.waiting', i.waiting, { queue: i.key.replace('queue:', '') });
  }
  const open = new Map(
    (await prisma.systemIncident.findMany({ where: { resolvedAt: null } }))
      .filter((i) => mine(i.key))
      .map((i) => [i.key, i]),
  );

  for (const item of items) {
    const incident = open.get(item.key);
    open.delete(item.key);
    if (isBad(item) && item.because) continue; // staff hear about what caused it
    if (isBad(item) && !item.quiet) {
      const data = {
        level: item.status,
        summary: item.summary.slice(0, 500),
        label: item.label.slice(0, 160),
      };
      if (!incident) {
        if (opts.settling) continue;
        const made = await prisma.systemIncident.createMany({
          data: [
            {
              ...data,
              key: item.key,
              brandId: item.brandId ?? null,
              openedAt: now,
              lastSeenAt: now,
              notifiedAt: now,
            },
          ],
          skipDuplicates: true,
        });
        if (!made.count) continue; // the other program was first
        const row = await prisma.systemIncident.findFirst({ where: { key: item.key, resolvedAt: null } });
        if (!row) continue;
        out.opened.push(item.key);
        log.error('something stopped or fell behind', {
          part: item.key,
          state: item.status,
          summary: item.summary,
        });
        await tell(
          prisma,
          row,
          {
            title: titleOf(item),
            body: 'Open System health to see what it means for partners.',
            state: 'opened',
          },
          opts,
          now,
        );
        continue;
      }
      const worse = incident.level === 'warn' && item.status === 'down';
      const reminder = now.getTime() - (incident.notifiedAt ?? incident.openedAt).getTime() >= DAY;
      const claimed = await prisma.systemIncident.updateMany({
        where: {
          id: incident.id,
          resolvedAt: null,
          ...((worse || reminder) && { notifiedAt: incident.notifiedAt }),
        },
        data: { ...data, lastSeenAt: now, ...((worse || reminder) && { notifiedAt: now }) },
      });
      if ((worse || reminder) && claimed.count) {
        out.reminded.push(item.key);
        await tell(
          prisma,
          incident,
          { title: titleOf(item), body: `It started ${ago(incident.openedAt, now)}.`, state: 'lasting' },
          opts,
          now,
        );
      }
      continue;
    }
    if (!incident || item.status === 'unknown') continue;
    if (await close(prisma, incident, now)) {
      out.resolved.push(item.key);
      log.info('works again', { part: item.key });
      // Turned off or paused by staff: nothing to announce
      if (item.status === 'ok')
        await tell(
          prisma,
          incident,
          {
            title: titled(item.label, item.label.endsWith('?') ? 'Yes, again' : 'fine again'),
            body: `${capital(item.summary)}. The problem started ${ago(incident.openedAt, now)}.`,
            state: 'resolved',
          },
          opts,
          now,
        );
    }
  }
  // What no longer exists (a removed connector)
  for (const incident of open.values())
    if (await close(prisma, incident, now)) out.resolved.push(incident.key);
  return out;
}

const close = async (prisma: PrismaClient, i: SystemIncident, now: Date) =>
  (
    await prisma.systemIncident.updateMany({
      where: { id: i.id, resolvedAt: null },
      data: { resolvedAt: now, lastSeenAt: now },
    })
  ).count > 0;

// ─── The loop ─────────────────────────────────────────────────────

interface Emergency {
  people: { name: string; email: string }[];
  channels: Pick<AlertChannel, 'id' | 'kind' | 'urlEnc'>[];
}

/** Straight to the last known people and channels, without the database. */
async function tellWithoutDatabase(
  to: Emergency,
  title: string,
  detail: string,
  resolved: boolean,
  opts: WatchOptions,
) {
  const sent = await Promise.allSettled([
    ...to.people.map(async (p) => {
      const m = renderTemplate('system_alert', { name: p.name, title, detail, resolved }, {});
      const r = await (opts.sendMail ?? sendMail)({
        to: p.email,
        subject: m.subject,
        html: m.html,
        text: m.text,
      });
      if (!r.ok) throw new Error(r.error ?? 'not sent');
    }),
    ...to.channels.map(async (c) => {
      const r = await sendChatMessage(c, { title, body: detail, link: `${appUrl()}/admin/system` }, opts);
      if (!r.ok) throw new Error(r.error ?? 'not sent');
    }),
  ]);
  const failed = sent.filter((s) => s.status === 'rejected').length;
  log.error(title, { told: sent.length - failed, notTold: failed });
}

/** One round of the loop, kept apart so tests can step through it. */
export function createWatch(
  prisma: PrismaClient,
  opts: WatchOptions & {
    /** Also tell staff when the database is away (one program only: the web app) */
    databaseAlerts?: boolean;
    startedAt?: Date;
  } = {},
) {
  let settledAt = (opts.startedAt ?? new Date()).getTime() + SETTLE_MS;
  let emergency: Emergency | null = null;
  let knownAt = 0;
  let misses = 0;
  let downSince: Date | null = null;
  let told = false;

  return async function round(now = new Date()): Promise<WatchResult | null> {
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch (e) {
      misses++;
      downSince ??= now;
      if (misses === 1) log.error('the database does not answer', e);
      // Three rounds in a row: not a restart
      if (opts.databaseAlerts && !told && misses >= 3 && emergency) {
        told = true;
        await tellWithoutDatabase(
          emergency,
          `Database: does not answer since ${downSince.toISOString().slice(11, 16)} UTC`,
          'Nothing works without it: clicks, sign-ups and the portal fail until it is back.',
          false,
          opts,
        );
      }
      return null;
    }
    if (downSince) {
      if (told && emergency)
        await tellWithoutDatabase(
          emergency,
          'Database: answers again',
          `It was away since ${downSince.toISOString().slice(11, 16)} UTC. Clicks made in that time were not counted.`,
          true,
          opts,
        );
      log.info('the database answers again', { awayMs: now.getTime() - downSince.getTime() });
      // The other programs could not write their heartbeats either: give them a moment
      settledAt = Math.max(settledAt, now.getTime() + 2 * 60_000);
      downSince = null;
      told = false;
      misses = 0;
    }
    if (opts.databaseAlerts && now.getTime() - knownAt > 10 * 60_000) {
      emergency = {
        people: await recipients(prisma),
        channels: await prisma.alertChannel.findMany({
          where: { isActive: true, categories: { has: 'system' } },
          select: { id: true, kind: true, urlEnc: true },
        }),
      };
      knownAt = now.getTime();
    }
    return watchSystem(prisma, {
      ...opts,
      now,
      settling: opts.settling ?? now.getTime() < settledAt,
    });
  };
}

/** Watches once a minute, in the background. */
export function startWatch(
  prisma: PrismaClient,
  opts: Parameters<typeof createWatch>[1] & { everyMs?: number } = {},
): () => void {
  const round = createWatch(prisma, opts);
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    round()
      .catch((e) => log.error('the state of the system could not be checked', e))
      .finally(() => {
        busy = false;
      });
  }, opts.everyMs ?? 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
