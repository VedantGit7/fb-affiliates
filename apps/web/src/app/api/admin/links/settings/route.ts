/**
 * The brand's link settings: its tracking domain (links are https://<domain>/r/…), the website
 * links go to by default, the other hosts links may land on, and whether partners may add their
 * own tracking domain (BEY-9). The tracker picks changes up within a minute.
 */
import { parseDomain } from '@fb/shared/marketing';
import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { hostInput } from '@/lib/marketing-input';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const Update = z
  .object({
    trackingDomain: z
      .string()
      .trim()
      .nullable()
      .transform((v, ctx) => {
        if (!v) return null;
        const r = parseDomain(v);
        if ('error' in r) {
          ctx.addIssue({ code: 'custom', message: `Tracking domain: ${r.error}` });
          return z.NEVER;
        }
        return r.domain;
      }),
    landingUrl: z
      .string()
      .trim()
      .max(2048)
      .nullable()
      .refine(
        (v) => !v || /^https?:\/\/[^/\s]+/i.test(v),
        'Website: enter a full address, e.g. https://fundedbeyond.com',
      )
      .transform((v) => v || null),
    allowedRedirectHosts: z.array(hostInput).max(50),
    partnerDomainsEnabled: z.boolean(),
  })
  .partial()
  .strict();

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const me = staffContext(request);
  if (!me) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const parsed = Update.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
  const data = parsed.data;
  if (data.trackingDomain) {
    const taken = await prisma.partnerDomain.findUnique({
      where: { domain: data.trackingDomain },
      select: { id: true },
    });
    if (taken) return NextResponse.json({ error: 'A partner uses that domain' }, { status: 409 });
  }
  if (data.allowedRedirectHosts) data.allowedRedirectHosts = [...new Set(data.allowedRedirectHosts)];
  const before = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: {
      trackingDomain: true,
      landingUrl: true,
      allowedRedirectHosts: true,
      partnerDomainsEnabled: true,
    },
  });
  await prisma.brand.update({ where: { id: brandNow() }, data });
  await logAuditAction({
    request,
    actorId: me.userId,
    action: 'brand.link_settings',
    objectType: 'BRAND',
    objectId: brandNow(),
    payload: { before, after: data },
  });
  return NextResponse.json({ ok: true });
}
