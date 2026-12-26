/** What a lead of this offer would be sent as, for a sample lead (nothing is sent; the key is hidden) */
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { brandNow } from '@/lib/brand-context';
import { leadSettings, previewRequest } from '@/lib/leads';
import { bad } from '@/lib/network-admin';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'leads.view');
  if (denied) return denied;
  const outOfScope = await requireFullScope(request);
  if (outOfScope) return outOfScope;
  const { id } = await params;
  const p = await prisma.leadProduct.findUnique({ where: { offerId: id } });
  if (!p?.url) return bad('Save an address to send leads to first', 409);
  const { fields } = await leadSettings(prisma, brandNow());
  return NextResponse.json(previewRequest(p, fields));
}
