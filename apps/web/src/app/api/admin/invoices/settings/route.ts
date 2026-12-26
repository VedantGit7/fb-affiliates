/**
 * The company's legal details printed on self-billing invoices (FIN-7). They are copied onto each
 * invoice when it is issued, so a change applies to invoices issued from then on.
 */
import { missingCompanyDetails, readInvoiceCompany } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { logAuditAction } from '@/lib/audit';
import { brandNow } from '@/lib/brand-context';
import { invoiceSettingsSchema } from '@/lib/payments';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

async function load() {
  const brand = await prisma.brand.findUniqueOrThrow({
    where: { id: brandNow() },
    select: { name: true, invoiceSettings: true },
  });
  const company = readInvoiceCompany(brand.invoiceSettings, brand.name);
  return { company, missing: missingCompanyDetails(company) };
}

export async function GET(request: NextRequest) {
  const denied = requirePermission(request, 'invoices.view');
  if (denied) return denied;
  return NextResponse.json(await load());
}

export async function PUT(request: NextRequest) {
  const denied = requirePermission(request, 'invoices.manage');
  if (denied) return denied;
  const staff = staffContext(request);
  const parsed = invoiceSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Invalid company details', issues: parsed.error.issues },
      { status: 400 },
    );
  await prisma.brand.update({ where: { id: brandNow() }, data: { invoiceSettings: parsed.data } });
  await logAuditAction({
    request,
    actorId: staff?.userId ?? 'unknown',
    action: 'invoice_settings.update',
    objectType: 'brand',
    objectId: brandNow(),
    payload: { fields: Object.keys(parsed.data) },
  });
  return NextResponse.json(await load());
}
