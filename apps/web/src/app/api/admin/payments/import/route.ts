/**
 * Upload of payment results (SPEC FIN-5): a CSV with `payment_id` (and `part_id` for one transfer of
 * a split payment), `status` (paid or failed), `reference` and, for failures, `reason`. Usually the
 * export file with those columns filled in. Rows without a status are skipped; each row is applied
 * on its own and reported back. The partner is emailed once their payment is settled.
 */
import { markFailed, markPaid, PaymentError } from '@fb/engine';
import { type NextRequest, NextResponse } from 'next/server';
import { requireFullScope } from '@/lib/access';
import { logAuditAction } from '@/lib/audit';
import { csvRecords } from '@/lib/csv';
import { notifySettled } from '@/lib/notify';
import { requirePermission, staffContext } from '@/lib/permissions';
import { prisma } from '@/lib/prisma';

const MAX_BYTES = 2_000_000;

export async function POST(request: NextRequest) {
  const denied = requirePermission(request, 'payouts.execute');
  if (denied) return denied;
  const whole = await requireFullScope(request);
  if (whole) return whole;
  const staff = staffContext(request);
  const by = staff?.userId ?? null;
  const type = request.headers.get('content-type') ?? '';
  const text = type.includes('application/json')
    ? String(((await request.json().catch(() => null)) as { csv?: unknown } | null)?.csv ?? '')
    : await request.text();
  if (!text.trim()) return NextResponse.json({ error: 'Send the CSV file' }, { status: 400 });
  if (text.length > MAX_BYTES) return NextResponse.json({ error: 'The file is too large' }, { status: 413 });
  const records = csvRecords(text);
  if (records.length && !('payment_id' in records[0]))
    return NextResponse.json({ error: 'The file needs a payment_id column' }, { status: 400 });

  const results: { row: number; paymentId: string; result: string }[] = [];
  let paid = 0;
  let failed = 0;
  for (const [i, r] of records.entries()) {
    const status = (r.status ?? '').toLowerCase();
    const paymentId = r.payment_id ?? '';
    const partId = r.part_id || undefined;
    if (!status) continue;
    try {
      if (status === 'paid') {
        await markPaid(prisma, paymentId, { by, reference: r.reference || null, partId });
        await notifySettled(paymentId);
        paid++;
      } else if (status === 'failed') {
        await markFailed(prisma, paymentId, r.reason || r.reference || 'failed (CSV upload)', { by, partId });
        await notifySettled(paymentId);
        failed++;
      } else {
        results.push({ row: i + 2, paymentId, result: `unknown status "${status}" (use paid or failed)` });
        continue;
      }
      results.push({ row: i + 2, paymentId, result: status });
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      results.push({ row: i + 2, paymentId, result: `error: ${e.message}` });
    }
  }
  await logAuditAction({
    request,
    actorId: by ?? 'unknown',
    action: 'payment.import',
    objectType: 'payment_batch',
    objectId: 'csv',
    payload: {
      rows: records.length,
      paid,
      failed,
      errors: results.filter((r) => r.result.startsWith('error') || r.result.startsWith('unknown')).length,
    },
  });
  return NextResponse.json({ paid, failed, results });
}
