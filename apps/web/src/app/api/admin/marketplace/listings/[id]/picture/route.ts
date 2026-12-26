/** A listing's picture in the public marketplace (MKP-1). Audited. */
import type { NextRequest } from 'next/server';
import { changeMarketplacePicture } from '@/lib/marketplace-pictures';
import { requirePermission } from '@/lib/permissions';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  return changeMarketplacePicture(request, (await params).id, true);
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  return changeMarketplacePicture(request, (await params).id, false);
}
