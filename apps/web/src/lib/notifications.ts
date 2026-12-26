/**
 * The notification centre (COMM-3, PRT-16, BEY-16) for both staff and partners: the bell's list
 * and unread count, read state, each person's choices, email language, and their devices for
 * web push. Served under /api/notifications, which the proxy treats as a signed-in area for
 * everyone (the person comes from the verified USER_ID_HEADER).
 *
 * Notifications are made by @fb/mail (with emails, and notifyStaff for staff work); pushes are
 * sent by the worker.
 */
import type { PushSubscription } from '@fb/db';
import { vapidConfig } from '@fb/mail';
import {
  type Audience,
  type CategoryDef,
  categoriesFor,
  EMAIL_LANGUAGE_KEYS,
  EMAIL_LANGUAGES,
  isEmailLanguage,
  isPushEndpoint,
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  notificationSettings,
} from '@fb/shared/notifications';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { offeredLanguages } from '@/lib/languages';
import { USER_ID_HEADER, USER_ROLE_HEADER } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';
import { telegramFor } from '@/lib/telegram-bot';

/** Devices one person may register for push */
export const MAX_PUSH_DEVICES = 10;
export const PAGE_SIZE = 20;

export interface Me {
  userId: string;
  audience: Audience;
}

/** The signed-in person, or a 401 (the proxy has already checked the session). */
export function me(request: Request): Me | NextResponse {
  const userId = request.headers.get(USER_ID_HEADER);
  if (!userId) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  return { userId, audience: request.headers.get(USER_ROLE_HEADER) === 'ADMIN' ? 'staff' : 'partner' };
}

export interface NotificationView {
  id: string;
  category: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  read: boolean;
  createdAt: string;
}

const view = (n: {
  id: string;
  category: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  readAt: Date | null;
  createdAt: Date;
}): NotificationView => ({
  id: n.id,
  category: n.category,
  kind: n.kind,
  title: n.title,
  body: n.body,
  url: n.url,
  read: n.readAt != null,
  createdAt: n.createdAt.toISOString(),
});

const SELECT = {
  id: true,
  category: true,
  kind: true,
  title: true,
  body: true,
  url: true,
  readAt: true,
  createdAt: true,
} as const;

/** Newest first; `before` is the last ID of the previous page. */
export async function listNotifications(
  userId: string,
  opts: { before?: string | null; unreadOnly?: boolean; limit?: number } = {},
) {
  const limit = Math.min(Math.max(opts.limit ?? PAGE_SIZE, 1), 50);
  const cursor = opts.before
    ? await prisma.notification.findFirst({
        where: { id: opts.before, userId },
        select: { createdAt: true, id: true },
      })
    : null;
  const rows = await prisma.notification.findMany({
    where: {
      userId,
      ...(opts.unreadOnly && { readAt: null }),
      ...(cursor && {
        OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: SELECT,
  });
  const unread = await prisma.notification.count({ where: { userId, readAt: null } });
  return {
    items: rows.slice(0, limit).map(view),
    more: rows.length > limit,
    unread,
  };
}

/** The newest unread one (the service worker shows it when a push arrives). */
export async function latestUnread(userId: string): Promise<NotificationView | null> {
  const n = await prisma.notification.findFirst({
    where: { userId, readAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: SELECT,
  });
  return n ? view(n) : null;
}

export const markReadSchema = z
  .object({
    ids: z.array(z.string().min(1).max(40)).max(100).optional(),
    all: z.literal(true).optional(),
  })
  .refine((v) => v.all || v.ids?.length, { message: 'Give ids or all' });

export async function markRead(userId: string, input: z.infer<typeof markReadSchema>, now = new Date()) {
  const r = await prisma.notification.updateMany({
    where: { userId, readAt: null, ...(input.all ? {} : { id: { in: input.ids ?? [] } }) },
    data: { readAt: now },
  });
  return r.count;
}

// ─── Choices ─────────────────────────────────────────────────────────

export async function settingsView(m: Me) {
  const user = await prisma.user.findUnique({
    where: { id: m.userId },
    select: {
      locale: true,
      notificationSettings: true,
      pushSubscriptions: { select: { id: true, userAgent: true, createdAt: true, lastSentAt: true } },
    },
  });
  const prefs = notificationSettings(user?.notificationSettings);
  const vapid = vapidConfig();
  return {
    // The partners' bot, when there is one to connect
    telegram: m.audience === 'partner' ? await telegramFor(m.userId) : null,
    audience: m.audience,
    categories: categoriesFor(m.audience).map((key) => {
      const def = NOTIFICATION_CATEGORIES[key] as CategoryDef;
      return {
        key,
        label: def.label,
        required: !!def.required,
        inApp: prefs.inApp[key],
        push: prefs.push[key],
        telegram: prefs.telegram[key],
      };
    }),
    locale: user?.locale ?? 'en',
    /** Languages the portal itself is in too, besides English */
    portalLanguages: await offeredLanguages(),
    languages: EMAIL_LANGUAGE_KEYS.map((code) => ({ code, label: EMAIL_LANGUAGES[code] })),
    push: {
      available: !!vapid,
      publicKey: vapid?.publicKey ?? null,
      devices: (user?.pushSubscriptions ?? []).map((d) => ({
        id: d.id,
        device: deviceName(d.userAgent),
        addedAt: d.createdAt.toISOString(),
        lastSentAt: d.lastSentAt?.toISOString() ?? null,
      })),
    },
  };
}

export const settingsSchema = z.object({
  locale: z.string().refine(isEmailLanguage, 'Not a language emails can be written in').optional(),
  categories: z
    .array(
      z.object({
        key: z.string().max(40),
        inApp: z.boolean().optional(),
        push: z.boolean().optional(),
        telegram: z.boolean().optional(),
      }),
    )
    .max(40)
    .optional(),
});

export async function saveSettings(m: Me, input: z.infer<typeof settingsSchema>) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: m.userId },
    select: { notificationSettings: true },
  });
  const allowed = new Set<string>(categoriesFor(m.audience));
  const current = notificationSettings(user.notificationSettings);
  for (const c of input.categories ?? []) {
    if (!allowed.has(c.key)) continue;
    const key = c.key as NotificationCategory;
    if (c.inApp != null && !(NOTIFICATION_CATEGORIES[key] as CategoryDef).required)
      current.inApp[key] = c.inApp;
    if (c.push != null) current.push[key] = c.push;
    if (c.telegram != null) current.telegram[key] = c.telegram;
  }
  // Stored as the merged result, so later default changes do not flip a choice already made
  const stored = notificationSettings(current);
  await prisma.user.update({
    where: { id: m.userId },
    data: {
      notificationSettings: { ...stored },
      ...(input.locale && { locale: input.locale }),
    },
  });
}

// ─── Devices for web push ────────────────────────────────────────────

export const subscribeSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});

/** Saves this browser for push. A browser that was someone else's moves to this person. */
export async function subscribe(m: Me, input: z.infer<typeof subscribeSchema>, userAgent: string | null) {
  if (!vapidConfig())
    return { error: 'Push notifications are not set up on this server.', status: 409 } as const;
  if (!isPushEndpoint(input.endpoint))
    return { error: 'This browser’s push service is not supported.', status: 422 } as const;
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
  if (!existing) {
    const count = await prisma.pushSubscription.count({ where: { userId: m.userId } });
    if (count >= MAX_PUSH_DEVICES)
      return {
        error: `You can get notifications on up to ${MAX_PUSH_DEVICES} devices. Turn one off first.`,
        status: 409,
      } as const;
  }
  const data = {
    userId: m.userId,
    p256dh: input.keys.p256dh,
    auth: input.keys.auth,
    userAgent: userAgent?.slice(0, 300) ?? null,
    failures: 0,
  };
  const row: PushSubscription = existing
    ? await prisma.pushSubscription.update({ where: { id: existing.id }, data })
    : await prisma.pushSubscription.create({ data: { ...data, endpoint: input.endpoint } });
  return { id: row.id };
}

export async function unsubscribe(m: Me, by: { endpoint?: string; id?: string }) {
  const r = await prisma.pushSubscription.deleteMany({
    where: { userId: m.userId, ...(by.id ? { id: by.id } : { endpoint: by.endpoint ?? '' }) },
  });
  return r.count;
}

/** "Chrome on Windows" from a user agent; good enough to tell devices apart. */
export function deviceName(ua: string | null | undefined): string {
  if (!ua) return 'A browser';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'A browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return os ? `${browser} on ${os}` : browser;
}
