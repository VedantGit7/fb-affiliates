/**
 * The lists staff can edit (SET-7): traffic sources asked at sign-up, reasons offered when something
 * is refused, partner tags. Every staff member reads them (dialogs offer the entries); changing one
 * needs settings.manage. PUT `{ key, entries }` replaces a list; `entries: null` brings back the
 * built-in ones.
 */
import { cleanList, LIST_INFO, LIST_KEYS, MAX_LIST_ENTRIES, readLists } from '@fb/shared/lists';
import { normaliseTags } from '@fb/shared/partners';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const input = z
  .object({ key: z.enum(LIST_KEYS), entries: z.array(z.string().max(500)).max(200).nullable() })
  .strict();

const stored = async (brandId: string) =>
  ((await prisma.brand.findUniqueOrThrow({ where: { id: brandId }, select: { lists: true } })).lists ??
    {}) as Record<string, string[]>;

const view = (raw: Record<string, string[]>) => {
  const lists = readLists(raw);
  return {
    lists: LIST_INFO.map((l) => ({ ...l, entries: lists[l.key], builtIn: !Array.isArray(raw[l.key]) })),
  };
};

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'dashboard.view');
  if (denied) return denied;
  return NextResponse.json(view(await stored(currentBrandId(request))));
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const refuse = (error: string) => NextResponse.json({ error }, { status: 400 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse('Invalid list');
  const { key } = parsed.data;
  const info = LIST_INFO.find((l) => l.key === key) as (typeof LIST_INFO)[number];
  let entries = parsed.data.entries && cleanList(parsed.data.entries);
  if (entries) {
    if (key === 'partnerTags') {
      const { tags, invalid } = normaliseTags(entries);
      if (invalid.length) return refuse(`Not a valid tag: ${invalid[0]}`);
      entries = tags;
    }
    if (entries.length < info.min) return refuse(`${info.label}: keep at least one entry`);
    if (entries.length > MAX_LIST_ENTRIES)
      return refuse(`${info.label}: at most ${MAX_LIST_ENTRIES} entries`);
    const long = entries.find((e) => e.length > info.maxLength);
    if (long) return refuse(`At most ${info.maxLength} characters: “${long.slice(0, 40)}…”`);
  }
  const brandId = currentBrandId(request);
  const before = await stored(brandId);
  const { [key]: _old, ...rest } = before;
  const after = entries ? { ...rest, [key]: entries } : rest;
  await prisma.brand.update({ where: { id: brandId }, data: { lists: after } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'lists.update',
    objectType: 'brand',
    objectId: key,
    payload: { before: readLists(before)[key], after: readLists(after)[key] },
  });
  return NextResponse.json(view(after));
}
