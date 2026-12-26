/** The public marketplace's own picture, at the top of the directory (MKP-1). Audited. */
import type { NextRequest } from 'next/server';
import { changeMarketplacePicture } from '@/lib/marketplace-pictures';
import { requirePermission } from '@/lib/permissions';

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  return changeMarketplacePicture(request, null, true);
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'marketplace.manage');
  if (denied) return denied;
  return changeMarketplacePicture(request, null, false);
}
