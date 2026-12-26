/** Refferq's resources API, retired in step 2.9: creatives replace it (/api/admin/creatives). */
import type { NextRequest } from 'next/server';
import { legacyGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  return legacyGone('resources');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  return legacyGone('resources');
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  return legacyGone('resources');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'creatives.view');
  if (denied) return denied;
  return legacyGone('resources');
}
