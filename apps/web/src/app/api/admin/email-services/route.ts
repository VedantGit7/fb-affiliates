/**
 * Email services (step 5.8): GET lists the brand's services in order with today's and this month's
 * use; POST adds one (switched off until staff switch it on, after a test email if they like).
 */
import { encryptMailCredentials, MAX_MAIL_PROVIDERS, providerUsage } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { presentService, presetList, serviceCreate } from '@/lib/email-services';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'emails.view');
  if (denied) return denied;
  const list = await prisma.mailProvider.findMany({
    where: { brandId: brandNow() },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  const usage = await providerUsage(
    prisma,
    list.map((p) => p.id),
  );
  return NextResponse.json({
    services: list.map((p) =>
      presentService(
        p,
        usage.find((u) => u.id === p.id),
      ),
    ),
    presets: presetList(),
    onlyTo:
      (process.env.EMAIL_ONLY_TO ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean)
        .join(', ') || null,
  });
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const parsed = serviceCreate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? 'Invalid input',
        field: parsed.error.issues[0]?.path.join('.'),
      },
      { status: 400 },
    );
  const b = parsed.data;
  const brandId = brandNow();
  const count = await prisma.mailProvider.count({ where: { brandId } });
  if (count >= MAX_MAIL_PROVIDERS)
    return NextResponse.json({ error: `At most ${MAX_MAIL_PROVIDERS} email services` }, { status: 400 });
  const service = await prisma.$transaction(async (tx) => {
    const created = await tx.mailProvider.create({
      data: {
        brandId,
        name: b.name,
        preset: b.preset,
        host: b.host,
        port: b.port,
        secure: b.secure,
        fromEmail: b.fromEmail || null,
        dailyLimit: b.dailyLimit ?? null,
        monthlyLimit: b.monthlyLimit ?? null,
        position: count,
        enabled: false,
      },
    });
    if (!b.signIn) return created;
    return tx.mailProvider.update({
      where: { id: created.id },
      data: { credentialsEncrypted: encryptMailCredentials(created.id, b.signIn) },
    });
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'email_service.created',
    objectType: 'email_service',
    objectId: service.id,
    // Never the sign-in itself
    payload: {
      name: b.name,
      preset: b.preset,
      host: b.host,
      port: b.port,
      dailyLimit: b.dailyLimit ?? null,
      monthlyLimit: b.monthlyLimit ?? null,
      signIn: !!b.signIn,
    },
  });
  return NextResponse.json({ service: presentService(service, undefined) }, { status: 201 });
}
