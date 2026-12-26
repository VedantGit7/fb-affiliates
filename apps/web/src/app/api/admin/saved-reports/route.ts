/** Refferq's saved reports, retired in step 1.9: saved views on the Reports page replace them. */
import type { NextRequest } from 'next/server';
import { legacyReportGone } from '@/lib/legacy';
import { requirePermission } from '@/lib/permissions';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  return legacyReportGone('saved-reports');
}

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  return legacyReportGone('saved-reports');
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  return legacyReportGone('saved-reports');
}

export async function DELETE(request: NextRequest) {
  const denied = requirePermission(request, 'reports.view');
  if (denied) return denied;
  return legacyReportGone('saved-reports');
}
