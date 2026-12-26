/**
 * Slack and Discord channels that get staff alerts (SPEC BEY-16): their settings. Queuing and
 * sending is in @fb/mail (alerts.ts). A channel's address lets anyone post to it, so it is
 * encrypted and never shown again.
 */
import { randomUUID } from 'node:crypto';
import { encryptAlertUrl, sendChatMessage } from '@fb/mail';
import { ALERT_CATEGORIES, ALERT_KINDS, type AlertKind, alertUrlProblem } from '@fb/shared/chat-alerts';
import { NOTIFICATION_CATEGORIES } from '@fb/shared/notifications';
import { z } from 'zod';
import { prisma } from './prisma';
import { appOrigin } from './security-headers';

export const MAX_CHANNELS = 20;

const fields = {
  name: z.string().trim().min(1, 'Give the channel a name').max(80),
  url: z.string().trim().min(1, 'Enter the channel’s webhook address').max(500),
  categories: z
    .array(z.enum(ALERT_CATEGORIES as [string, ...string[]]))
    .min(1, 'Choose at least one kind of alert')
    .max(ALERT_CATEGORIES.length)
    .transform((c) => [...new Set(c)]),
};
export const newChannel = z
  .object({ kind: z.enum(Object.keys(ALERT_KINDS) as [AlertKind, ...AlertKind[]]), ...fields })
  .strict();
export const channelChange = z
  .object({
    name: fields.name.optional(),
    url: fields.url.optional(),
    categories: fields.categories.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export async function listChannels() {
  const channels = await prisma.alertChannel.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      kind: true,
      name: true,
      categories: true,
      isActive: true,
      createdAt: true,
      createdBy: { select: { name: true } },
      messages: {
        where: { status: { in: ['SENT', 'FAILED'] } },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { status: true, error: true, createdAt: true },
      },
    },
  });
  return {
    channels: channels.map(({ messages, createdBy, ...c }) => ({
      ...c,
      createdBy: createdBy?.name ?? null,
      last: messages[0] ?? null,
    })),
    kinds: Object.entries(ALERT_KINDS).map(([key, k]) => ({
      key,
      label: k.label,
      example: k.example,
      help: k.help,
    })),
    categories: ALERT_CATEGORIES.map((key) => ({ key, label: NOTIFICATION_CATEGORIES[key].label })),
  };
}

export async function addChannel(input: z.infer<typeof newChannel>, createdById: string | null) {
  const problem = alertUrlProblem(input.kind, input.url);
  if (problem) return { error: problem } as const;
  if ((await prisma.alertChannel.count()) >= MAX_CHANNELS)
    return { error: `At most ${MAX_CHANNELS} channels. Delete one first.` } as const;
  const id = randomUUID();
  await prisma.alertChannel.create({
    data: {
      id,
      kind: input.kind,
      name: input.name,
      urlEnc: encryptAlertUrl(id, input.url),
      categories: input.categories,
      createdById,
    },
  });
  return { id } as const;
}

export async function changeChannel(id: string, input: z.infer<typeof channelChange>) {
  const old = await prisma.alertChannel.findUnique({
    where: { id },
    select: { kind: true, name: true, categories: true, isActive: true },
  });
  if (!old) return null;
  const { url, ...rest } = input;
  const problem = url ? alertUrlProblem(old.kind, url) : null;
  if (problem) return { error: problem } as const;
  await prisma.alertChannel.update({
    where: { id },
    data: { ...rest, ...(url && { urlEnc: encryptAlertUrl(id, url) }) },
  });
  return { before: old } as const;
}

export async function testChannel(id: string, by: string) {
  const c = await prisma.alertChannel.findUnique({ where: { id } });
  if (!c) return null;
  const r = await sendChatMessage(c, {
    title: 'Test from Funded Beyond Partners',
    body: `${by} sent this to check that alerts arrive here.`,
    link: `${appOrigin()}/admin`,
  });
  return r.ok ? { ok: true, error: null } : { ok: false, error: r.error };
}
