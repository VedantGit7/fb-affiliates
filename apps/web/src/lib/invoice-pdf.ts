/**
 * The self-billing invoice as a PDF (FIN-7), drawn from what the invoice stored when it was issued
 * (supplier, customer, lines, paid parts), so it reads the same every time it is downloaded.
 * pdf-lib (MIT) with Inter (OFL, apps/web/assets/fonts) so names in any Latin, Greek or Cyrillic
 * script print; characters the font lacks become "?".
 */
import type { Invoice } from '@fb/db';
import type { InvoiceCompany, InvoiceLine, InvoicePaidPart, InvoiceSupplier } from '@fb/engine';
import { formatMoney } from '@fb/shared/currencies';
import { PDFDocument, type PDFFont, type PDFPage, rgb } from 'pdf-lib';
import { loadFonts, pdfFontkit } from './pdf-fonts';

const A4: [number, number] = [595.28, 841.89];
const M = 48;
const INK = rgb(0.1, 0.11, 0.13);
const MUTED = rgb(0.42, 0.45, 0.5);
const RULE = rgb(0.86, 0.87, 0.9);

const money = (cents: number, currency: string) => formatMoney(cents, currency);
const day = (d: Date | string | null) =>
  d
    ? new Date(d).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';

export async function invoicePdf(invoice: Invoice): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(pdfFontkit);
  const [regularBytes, boldBytes] = await loadFonts();
  const regular = await doc.embedFont(regularBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  const supplier = invoice.supplier as unknown as InvoiceSupplier;
  const customer = invoice.customer as unknown as InvoiceCompany;
  const lines = invoice.lines as unknown as InvoiceLine[];
  const parts = invoice.paidParts as unknown as InvoicePaidPart[];
  const cur = invoice.currency;
  doc.setTitle(`Self-billing invoice ${invoice.number}`);
  doc.setAuthor(customer.legalName);
  doc.setCreator('Funded Beyond partner program');

  let page = doc.addPage(A4);
  let y = A4[1] - M;
  const width = A4[0] - 2 * M;

  /** Text the font can draw: anything it has no glyph for becomes "?". */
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

  /** Wraps `s` to `maxWidth`, returning the lines. */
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

  const block = (title: string, rows: string[], x: number, w: number): number => {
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

  // Heading
  text('Self-billing invoice', M, { font: bold, size: 18 });
  text(invoice.number, A4[0] - M, { font: bold, size: 12, right: true });
  y -= 16;
  text(
    invoice.status === 'CANCELLED'
      ? `CANCELLED on ${day(invoice.cancelledAt)}`
      : `Issued ${day(invoice.issuedAt)}`,
    A4[0] - M,
    { color: invoice.status === 'CANCELLED' ? rgb(0.7, 0.1, 0.1) : MUTED, right: true },
  );
  text(`Period ${invoice.period}`, M, { color: MUTED });
  y -= 30;

  // Supplier (the partner) and customer (the company)
  const half = (width - 24) / 2;
  const left = block(
    'From (supplier)',
    [
      supplier.name,
      supplier.name !== supplier.contactName ? supplier.contactName : '',
      supplier.address,
      supplier.country,
      supplier.taxId ? `Tax ID / VAT: ${supplier.taxId}` : '',
      supplier.email,
      `Partner code ${supplier.referralCode}`,
    ],
    M,
    half,
  );
  const right = block(
    'To (customer)',
    [
      customer.legalName,
      customer.address,
      customer.registrationNumber ? `Registration no. ${customer.registrationNumber}` : '',
      customer.taxId ? `Tax ID / VAT: ${customer.taxId}` : '',
      customer.email,
    ],
    M + half + 24,
    half,
  );
  y = Math.min(left, right) - 18;

  text('Issued by the customer on behalf of the supplier under a self-billing arrangement.', M, {
    size: 8.5,
    color: MUTED,
  });
  y -= 22;

  // Lines
  const rule = () => {
    page.drawLine({
      start: { x: M, y: y + 9 },
      end: { x: A4[0] - M, y: y + 9 },
      thickness: 0.6,
      color: RULE,
    });
  };
  text('Description', M, { font: bold, size: 8.5, color: MUTED });
  text(`Amount (${cur})`, A4[0] - M, { font: bold, size: 8.5, color: MUTED, right: true });
  y -= 6;
  rule();
  y -= 12;
  for (const l of lines) {
    const wrapped = wrap(l.label, regular, 9.5, width - 120);
    ensure(wrapped.length * 13 + 6);
    for (const [i, w] of wrapped.entries()) {
      text(w, M);
      if (i === 0) text(money(l.amountCents, cur), A4[0] - M, { right: true });
      y -= 13;
    }
    y -= 3;
  }
  rule();
  y -= 8;
  ensure(60);
  text('Total', M, { font: bold, size: 11 });
  text(money(invoice.amountBaseCents, cur), A4[0] - M, { font: bold, size: 11, right: true });
  y -= 15;
  if (invoice.feeCents) {
    text('Transfer fees taken off what was received', M, { color: MUTED });
    text(`− ${money(invoice.feeCents, cur)}`, A4[0] - M, { color: MUTED, right: true });
    y -= 13;
    text('Received', M, { color: MUTED });
    text(money(invoice.amountBaseCents - invoice.feeCents, cur), A4[0] - M, { color: MUTED, right: true });
    y -= 13;
  }
  // Tax wording comes from the company's invoice note (Payouts → Settings), set with the lawyer
  y -= 18;

  // How it was paid
  ensure(40 + parts.length * 28);
  text('Payment', M, { font: bold, size: 8.5, color: MUTED });
  y -= 6;
  rule();
  y -= 12;
  for (const x of parts) {
    ensure(30);
    const sent =
      x.currency === cur
        ? money(x.amountMinor, x.currency)
        : `${money(x.amountMinor, x.currency)} at ${Number(x.rate)} ${cur} per ${x.currency}`;
    text(`${x.method} · ${x.preview}`, M);
    text(money(x.amountBaseCents, cur), A4[0] - M, { right: true });
    y -= 12;
    text(
      [`Sent ${sent}`, x.paidAt ? day(x.paidAt) : '', x.reference ? `ref. ${x.reference}` : '']
        .filter(Boolean)
        .join(' · '),
      M,
      { size: 8.5, color: MUTED },
    );
    y -= 16;
  }

  if (customer.note) {
    y -= 8;
    const noteLines = wrap(customer.note, regular, 8.5, width);
    ensure(noteLines.length * 11 + 10);
    for (const l of noteLines) {
      text(l, M, { size: 8.5, color: MUTED });
      y -= 11;
    }
  }

  // Footer on every page
  const pages = doc.getPages();
  for (const [i, p] of pages.entries())
    drawFooter(p, `${invoice.number} · page ${i + 1} of ${pages.length}`, regular);
  return doc.save();
}

function drawFooter(page: PDFPage, s: string, font: PDFFont) {
  const size = 7.5;
  page.drawText(s, { x: A4[0] - M - font.widthOfTextAtSize(s, size), y: M - 20, size, font, color: MUTED });
}

/** The download response, named after the invoice number. */
export async function invoicePdfResponse(invoice: Invoice): Promise<Response> {
  const bytes = await invoicePdf(invoice);
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${invoice.number}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
