/**
 * Program Settings: the programme's names, website and portal address, and the company name and
 * logo partners see. Rebuilt in step 2.1: Refferq's money fields (minimum payout, payout term,
 * hold days, currency, cookie window) and its commission rules were removed, because nothing
 * applied them. Commission is set in Commission plans, payout rules in Payouts → Settings, and
 * amounts are in the brand's base currency.
 */
import { revalidateTag } from 'next/cache';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { legacyGone } from '@/lib/legacy';
import { linkSettings } from '@/lib/links';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const SELECT = {
  id: true,
  productName: true,
  programName: true,
  websiteUrl: true,
  portalSubdomain: true,
  companyName: true,
  companyLogo: true,
  updatedAt: true,
} as const;

const DEFAULTS = {
  programId: 'fb',
  productName: 'Funded Beyond',
  programName: 'Funded Beyond Partners',
  websiteUrl: 'https://fundedbeyond.com',
  portalSubdomain: '',
};

const text = (max: number) => z.string().trim().max(max);
const Update = z
  .object({
    productName: text(100).min(1, 'Enter the product name'),
    programName: text(120).min(1, 'Enter the programme name'),
    websiteUrl: z
      .string()
      .trim()
      .max(300)
      .url('Enter a full address, e.g. https://fundedbeyond.com')
      .refine((u) => /^https?:\/\//i.test(u), 'Use an http or https address'),
    portalSubdomain: text(200),
    companyName: text(200).nullable(),
    companyLogo: text(500).nullable(),
  })
  .partial()
  .strict();

async function current() {
  return (
    (await prisma.programSettings.findFirst({ select: SELECT })) ??
    (await prisma.programSettings.create({ data: DEFAULTS, select: SELECT }))
  );
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'settings.view');
  if (denied) return denied;
  // Where tracking links are served from, read on the server: the image is the same for every
  // environment, so the browser cannot have the address built in (step 5.8 deployment)
  const { trackerUrl } = await linkSettings(prisma);
  return NextResponse.json({ success: true, settings: await current(), trackerUrl });
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = Update.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      { error: issue?.message ?? 'Invalid settings', field: issue?.path.join('.') },
      { status: 400 },
    );
  }
  const before = await current();
  const data = Object.fromEntries(
    Object.entries(parsed.data).map(([k, v]) => [
      k,
      typeof v === 'string' && v === '' && k !== 'portalSubdomain' ? null : v,
    ]),
  );
  const settings = await prisma.programSettings.update({ where: { id: before.id }, data, select: SELECT });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? null,
    action: 'settings.program_updated',
    objectType: 'program_settings',
    objectId: settings.id,
    payload: { changed: Object.keys(parsed.data) },
  });
  revalidateTag('program-settings', 'default');
  return NextResponse.json({ success: true, settings });
}

/** Refferq's commission rules (create, update, delete), retired in step 2.1. */
export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  return legacyGone('programs');
}
