/** Change an email service (its address, sign-in, limits, on or off, try it again now), or remove it. */
import { encryptMailCredentials, providerUsage } from '@fb/mail';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { enableProblem, presentService, serviceUpdate } from '@/lib/email-services';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const { id } = await params;
  const current = await prisma.mailProvider.findFirst({ where: { id, brandId: brandNow() } });
  if (!current) return NextResponse.json({ error: 'Email service not found' }, { status: 404 });
  const parsed = serviceUpdate.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? 'Invalid input',
        field: parsed.error.issues[0]?.path.join('.'),
      },
      { status: 400 },
    );
  const b = parsed.data;
  const credentialsEncrypted = b.clearSignIn
    ? null
    : b.signIn
      ? encryptMailCredentials(id, b.signIn)
      : current.credentialsEncrypted;
  // A new address or sign-in is tried again at once
  const moved =
    credentialsEncrypted !== current.credentialsEncrypted ||
    (b.host !== undefined && b.host !== current.host) ||
    (b.port !== undefined && b.port !== current.port) ||
    (b.secure !== undefined && b.secure !== current.secure);
  const enabled = b.enabled ?? current.enabled;
  if (enabled && !current.enabled) {
    const problem = enableProblem({ credentialsEncrypted, host: b.host ?? current.host });
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }
  const service = await prisma.mailProvider.update({
    where: { id },
    data: {
      ...(b.name && { name: b.name }),
      ...(b.host !== undefined && { host: b.host }),
      ...(b.port !== undefined && { port: b.port }),
      ...(b.secure !== undefined && { secure: b.secure }),
      ...(b.fromEmail !== undefined && { fromEmail: b.fromEmail || null }),
      ...(b.dailyLimit !== undefined && { dailyLimit: b.dailyLimit }),
      ...(b.monthlyLimit !== undefined && { monthlyLimit: b.monthlyLimit }),
      credentialsEncrypted,
      enabled,
      ...((moved || b.resume || b.dailyLimit !== undefined || b.monthlyLimit !== undefined) && {
        pausedUntil: null,
        pauseReason: null,
      }),
    },
  });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'email_service.updated',
    objectType: 'email_service',
    objectId: id,
    payload: {
      ...Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'signIn')),
      ...(b.signIn && { signIn: 'changed' }),
    },
  });
  const [usage] = await providerUsage(prisma, [id]);
  return NextResponse.json({ service: presentService(service, usage) });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'settings.manage');
  if (denied) return denied;
  const { id } = await params;
  const current = await prisma.mailProvider.findFirst({ where: { id, brandId: brandNow() } });
  if (!current) return NextResponse.json({ error: 'Email service not found' }, { status: 404 });
  await prisma.mailProvider.delete({ where: { id } });
  await logAuditAction({
    request,
    actorId: staffContext(request)?.userId ?? 'unknown',
    action: 'email_service.deleted',
    objectType: 'email_service',
    objectId: id,
    payload: { name: current.name, host: current.host },
  });
  return new NextResponse(null, { status: 204 });
}
