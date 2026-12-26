/** The apps a staff member gets in the back office (APP-1): tours and the help chatbot, never outside scripts. */
import { type NextRequest, NextResponse } from 'next/server';
import { clientConfig } from '@/lib/apps';
import { staffPerson } from '@/lib/apps-person';
import { currentBrandId } from '@/lib/current-brand';
import { requirePermission } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'account.self');
  if (denied) return denied;
  const person = await staffPerson(request);
  if (!person) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  const c = await clientConfig(prisma, currentBrandId(request), person);
  return NextResponse.json({ ...c, scripts: [] });
}
