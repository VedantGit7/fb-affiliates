/**
 * A new secret the advertiser signs status updates with (LEAD-2). Shown once; the old one stops
 * working at once. Audited (the secret itself is not).
 */
import { randomBytes } from 'node:crypto';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { encryptedSecret, statusUrl } from '@/lib/leads';
import { audit, bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const p = await prisma.leadProduct.findUnique({
    where: { offerId: id },
    select: { id: true, statusSecret: true },
  });
  if (!p) return bad('Save the offer’s lead settings first', 409);
  const secret = `fbls_${randomBytes(24).toString('base64url')}`;
  await prisma.leadProduct.update({
    where: { id: p.id },
    data: { statusSecret: encryptedSecret(p.id, 'status', secret) },
  });
  await audit(
    request,
    'network.offer_lead_status_secret',
    'OFFER',
    id,
    { set: !!p.statusSecret },
    { set: true },
  );
  return NextResponse.json({ secret, url: statusUrl(id) });
}
