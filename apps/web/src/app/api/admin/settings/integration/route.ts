/**
 * Refferq's integration settings, retired in step 2.1 (nothing checked the key).
 */
import type { NextRequest } from 'next/server';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.view');
  if (denied) return denied;
  return legacyGone('integration');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  return legacyGone('integration');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'integrations.manage');
  if (denied) return denied;
  return legacyGone('integration');
}
