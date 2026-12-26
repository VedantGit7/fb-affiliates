/**
 * An advertiser invoice as a PDF (NET-6), drawn from what the invoice stored when it was issued
 * (issuer, customer, lines, notes) and what was paid since, so it reads the same every time.
 * pdf-lib (MIT) with Inter (OFL), like the partner invoices.
 */
import type { AdvertiserInvoice, AdvertiserPayment } from '@fb/db';
import type { AdvertiserInvoiceCustomer, AdvertiserInvoiceLine, InvoiceCompany } from '@fb/engine';
import { formatMoney } from '@fb/shared/currencies';
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib';
import { loadFonts, pdfFontkit } from './pdf-fonts';

const A4: [number, number] = [595.28, 841.89];
const M = 48;
const INK = rgb(0.1, 0.11, 0.13);
const MUTED = rgb(0.42, 0.45, 0.5);
const RULE = rgb(0.86, 0.87, 0.9);

const day = (d: Date | string | null) =>
  d
    ? new Date(d).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';

export async function advertiserInvoicePdf(
  invoice: AdvertiserInvoice & { payments: AdvertiserPayment[] },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(pdfFontkit);
  const [regularBytes, boldBytes] = await loadFonts();
  const regular = await doc.embedFont(regularBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  const issuer = invoice.issuer as unknown as InvoiceCompany;
  const customer = invoice.customer as unknown as AdvertiserInvoiceCustomer;
  const lines = invoice.lines as unknown as AdvertiserInvoiceLine[];
  const cur = invoice.currency;
  const money = (c: number) => formatMoney(c, cur);
  doc.setTitle(`Invoice ${invoice.number}`);
  doc.setAuthor(issuer.legalName);

  let page = doc.addPage(A4);
  let y = A4[1] - M;
  const width = A4[0] - 2 * M;
  const safe = (font: PDFFont, s: string) =>
    [...s.replace(/[\r\n\t]+/g, ' ')]
      .map((ch) => {
        try {
          font.encodeText(ch);
          return ch;
        } catch {
          return '?';
        }
      })
      .join('');
  const text = (
    s: string,
    x: number,
    o: { font?: PDFFont; size?: number; color?: typeof INK; right?: boolean } = {},
  ) => {
    const font = o.font ?? regular;
    const size = o.size ?? 9.5;
    const t = safe(font, s);
    const w = font.widthOfTextAtSize(t, size);
    page.drawText(t, { x: o.right ? x - w : x, y, size, font, color: o.color ?? INK });
  };
  const wrap = (s: string, font: PDFFont, size: number, maxWidth: number) => {
    const out: string[] = [];
    for (const para of s.split(/\n/)) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(safe(font, next), size) > maxWidth && line) {
          out.push(line);
          line = word;
        } else line = next;
      }
      if (line) out.push(line);
    }
    return out;
  };
  const ensure = (needed: number) => {
    if (y - needed < M + 40) {
      page = doc.addPage(A4);
      y = A4[1] - M;
    }
  };
  const block = (title: string, rows: string[], x: number, w: number) => {
    let yy = y;
    page.drawText(title.toUpperCase(), { x, y: yy, size: 7.5, font: bold, color: MUTED });
    yy -= 14;
    for (const r of rows.filter(Boolean))
      for (const l of wrap(r, regular, 9.5, w)) {
        page.drawText(safe(regular, l), { x, y: yy, size: 9.5, font: regular, color: INK });
        yy -= 13;
      }
    return yy;
  };
  const rule = () =>
    page.drawLine({
      start: { x: M, y: y + 9 },
      end: { x: A4[0] - M, y: y + 9 },
      thickness: 0.6,
      color: RULE,
    });
  const para = (s: string) => {
    if (!s.trim()) return;
    const ls = wrap(s, regular, 8.5, width);
    ensure(ls.length * 11 + 10);
    for (const l of ls) {
      text(l, M, { size: 8.5, color: MUTED });
      y -= 11;
    }
    y -= 8;
  };

  text('Invoice', M, { font: bold, size: 18 });
  text(invoice.number, A4[0] - M, { font: bold, size: 12, right: true });
  y -= 16;
  const voided = invoice.status === 'VOID';
  text(voided ? `CANCELLED on ${day(invoice.voidedAt)}` : `Issued ${day(invoice.issuedAt)}`, A4[0] - M, {
    color: voided ? rgb(0.7, 0.1, 0.1) : MUTED,
    right: true,
  });
  text(`Period ${day(invoice.periodFrom)} to ${day(invoice.periodTo)}`, M, { color: MUTED });
  y -= 13;
  if (!voided) text(`Due ${day(invoice.dueAt)}`, A4[0] - M, { color: MUTED, right: true });
  y -= 24;

  const half = (width - 24) / 2;
  const left = block(
    'From',
    [
      issuer.legalName,
      issuer.address,
      issuer.registrationNumber ? `Registration no. ${issuer.registrationNumber}` : '',
      issuer.taxId ? `Tax ID / VAT: ${issuer.taxId}` : '',
      issuer.email,
    ],
    M,
    half,
  );
  const right = block(
    'To',
    [
      customer.name,
      customer.address,
      customer.taxId ? `Tax ID / VAT: ${customer.taxId}` : '',
      customer.email,
    ],
    M + half + 24,
    half,
  );
  y = Math.min(left, right) - 22;

  text('Description', M, { font: bold, size: 8.5, color: MUTED });
  text('Results', A4[0] - M - 130, { font: bold, size: 8.5, color: MUTED, right: true });
  text(`Amount (${cur})`, A4[0] - M, { font: bold, size: 8.5, color: MUTED, right: true });
  y -= 6;
  rule();
  y -= 12;
  for (const l of lines) {
    const wrapped = wrap(l.label, regular, 9.5, width - 200);
    ensure(wrapped.length * 13 + 6);
    for (const [i, w] of wrapped.entries()) {
      text(w, M);
      if (i === 0) {
        text(String(l.count), A4[0] - M - 130, { right: true });
        text(money(l.amountCents), A4[0] - M, { right: true });
      }
      y -= 13;
    }
    y -= 3;
  }
  rule();
  y -= 8;
  ensure(80);
  text('Total', M, { font: bold, size: 11 });
  text(money(invoice.totalCents), A4[0] - M, { font: bold, size: 11, right: true });
  y -= 15;
  for (const p of invoice.payments) {
    text(`Received ${day(p.receivedAt)}${p.reference ? ` · ref. ${p.reference}` : ''}`, M, { color: MUTED });
    text(`− ${money(p.amountCents)}`, A4[0] - M, { color: MUTED, right: true });
    y -= 13;
  }
  if (!voided) {
    text('Open', M, { font: bold });
    text(money(Math.max(0, invoice.totalCents - invoice.paidCents)), A4[0] - M, { font: bold, right: true });
    y -= 13;
  }
  y -= 18;
  para(invoice.notes);
  para(issuer.note);
  para(invoice.footer);

  const pages = doc.getPages();
  for (const [i, p] of pages.entries()) {
    const s = `${invoice.number} · page ${i + 1} of ${pages.length}`;
    p.drawText(s, {
      x: A4[0] - M - regular.widthOfTextAtSize(s, 7.5),
      y: M - 20,
      size: 7.5,
      font: regular,
      color: MUTED,
    });
  }
  return doc.save();
}

export async function advertiserInvoicePdfResponse(
  invoice: AdvertiserInvoice & { payments: AdvertiserPayment[] },
): Promise<Response> {
  const bytes = await advertiserInvoicePdf(invoice);
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${invoice.number}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
