/**
 * An Events API connection for an advertiser (NET-1): the advertiser reports its results with
 * it, signed with the secret shown here once. It starts paused; staff turn it on in Integrations.
 * Its traders are the advertiser's own (their IDs never meet the brand's).
 */
import { encryptCredentials } from '@fb/ingest';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { newSigningSecret } from '@/lib/integrations';
import { audit, bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'network.manage');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const adv = await prisma.advertiser.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!adv) return bad('Advertiser not found', 404);
  const count = await prisma.connector.count({ where: { advertiserId: id } });
  const name = `${adv.name} results${count ? ` ${count + 1}` : ''}`.slice(0, 120);
  if (await prisma.connector.findFirst({ where: { name } }))
    return bad(`There is a connection called “${name}” already`, 409);
  const created = await prisma.connector.create({
    data: { platform: 'events_api', name, environment: 'LIVE', status: 'PAUSED', advertiserId: id },
  });
  const signingSecret = newSigningSecret();
  await prisma.connector.update({
    where: { id: created.id },
    data: { credentialsEncrypted: encryptCredentials(created.id, { signingSecret }) },
  });
  await audit(request, 'network.connector.create', 'connector', created.id, null, { advertiserId: id, name });
  return NextResponse.json(
    { connector: { id: created.id, name, status: 'PAUSED' }, signingSecret },
    { status: 201 },
  );
}
