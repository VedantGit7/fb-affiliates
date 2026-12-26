/**
 * Report exports (SPEC REP-2): any report as a table, written as CSV, XLSX or PDF. Money is in
 * the base currency (cents in the table, 2 decimals in the file), rates are fractions (shown as
 * %), times are UTC.
 */
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib';
import { toCsv } from './csv';
import { loadFonts, pdfFontkit } from './pdf-fonts';
import { type XlsxCell, type XlsxStyle, xlsxWorkbook } from './xlsx';

export type ExportKind = 'text' | 'count' | 'number' | 'money' | 'rate' | 'date' | 'flag';
export type ExportValue = string | number | boolean | null | undefined;

export interface ExportTable {
  title: string;
  /** The period and filters, under the title */
  subtitle: string;
  columns: { label: string; kind: ExportKind }[];
  rows: ExportValue[][];
  /** A totals row */
  footer?: ExportValue[];
  /** Lines above the table: opening balance, a note */
  notes?: string[];
  asOf?: string | null;
}

export const EXPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const isExportFormat = (v: string | null): v is ExportFormat =>
  !!v && (EXPORT_FORMATS as readonly string[]).includes(v);

/** Rows a PDF holds; longer reports are cut with a note (CSV and XLSX keep every row). */
export const PDF_MAX_ROWS = 2_000;

export const CONTENT_TYPES: Record<ExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

const decimal = (cents: number) => (cents / 100).toFixed(2);

/** A value as text, the way CSV and PDF show it. */
export function exportText(kind: ExportKind, v: ExportValue, opts: { grouped?: boolean } = {}): string {
  if (v === null || v === undefined || v === '') return '';
  switch (kind) {
    case 'money':
      if (typeof v !== 'number') return String(v);
      return opts.grouped
        ? new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
            v / 100,
          )
        : decimal(v);
    case 'rate':
      return typeof v === 'number' ? `${(v * 100).toFixed(2)}${opts.grouped ? '%' : ''}` : String(v);
    case 'count':
      return typeof v === 'number' && opts.grouped ? new Intl.NumberFormat('en-US').format(v) : String(v);
    case 'flag':
      return v ? 'yes' : '';
    case 'date': {
      const d = new Date(String(v));
      if (Number.isNaN(d.getTime())) return String(v);
      const iso = d.toISOString();
      return opts.grouped ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso;
    }
    default:
      return String(v);
  }
}

export function tableCsv(t: ExportTable): string {
  const header = t.columns.map((c) => (c.kind === 'rate' ? `${c.label} %` : c.label));
  const line = (r: ExportValue[]) => t.columns.map((c, i) => exportText(c.kind, r[i]));
  return toCsv(header, [...t.rows.map(line), ...(t.footer ? [line(t.footer)] : [])]);
}

const XLSX_STYLE: Record<ExportKind, XlsxStyle> = {
  text: 'text',
  count: 'int',
  number: 'decimal',
  money: 'money',
  rate: 'percent',
  date: 'date',
  flag: 'text',
};

function xlsxValue(kind: ExportKind, v: ExportValue): XlsxCell['v'] {
  if (v === null || v === undefined || v === '') return null;
  if (kind === 'money' && typeof v === 'number') return v / 100;
  if (kind === 'date') {
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? String(v) : d;
  }
  if (kind === 'flag') return v ? 'yes' : '';
  return v;
}

export function tableXlsx(t: ExportTable): Buffer {
  const head: XlsxCell[][] = [
    [{ v: t.title, s: 'bold' }],
    [{ v: t.subtitle }],
    ...(t.notes ?? []).map((n) => [{ v: n }]),
    [],
  ];
  const header = t.columns.map((c) => ({ v: c.label, s: 'bold' as const }));
  const line = (r: ExportValue[]) =>
    t.columns.map((c, i) => ({ v: xlsxValue(c.kind, r[i]), s: XLSX_STYLE[c.kind] }));
  const footer = t.footer
    ? [
        t.columns.map((c, i) => ({
          v: xlsxValue(c.kind, t.footer?.[i]),
          s: i === 0 ? ('bold' as const) : XLSX_STYLE[c.kind],
        })),
      ]
    : [];
  const widths = t.columns.map((c, i) =>
    Math.max(
      c.label.length + 2,
      c.kind === 'date' ? 17 : 0,
      ...t.rows.slice(0, 200).map((r) => exportText(c.kind, r[i], { grouped: true }).length + 2),
    ),
  );
  return xlsxWorkbook(t.title, [...head, header, ...t.rows.map(line), ...footer], {
    freezeRows: head.length + 1,
    widths,
  });
}

// ── PDF ──

const PAGE: [number, number] = [841.89, 595.28]; // A4 landscape
const M = 32;
const INK = rgb(0.1, 0.11, 0.13);
const MUTED = rgb(0.42, 0.45, 0.5);
const RULE = rgb(0.86, 0.87, 0.9);
const BAND = rgb(0.95, 0.96, 0.97);
const SIZE = 7.5;
const ROW = 12;

/** Characters the font cannot draw become "?" (as on invoices). */
function drawable(font: PDFFont, s: string): string {
  const set = font.getCharacterSet();
  return [...s].map((ch) => (set.includes(ch.codePointAt(0) ?? 0) ? ch : '?')).join('');
}

function fit(font: PDFFont, s: string, width: number): string {
  let t = drawable(font, s);
  if (font.widthOfTextAtSize(t, SIZE) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, SIZE) > width) t = t.slice(0, -1);
  return `${t}…`;
}

export async function tablePdf(t: ExportTable, now = new Date()): Promise<Uint8Array> {
  const [regular, bold] = await loadFonts();
  const doc = await PDFDocument.create();
  doc.registerFontkit(pdfFontkit);
  const font = await doc.embedFont(regular, { subset: true });
  const strong = await doc.embedFont(bold, { subset: true });
  doc.setTitle(t.title);
  doc.setCreator('Funded Beyond Partners');

  const rows = t.rows.slice(0, PDF_MAX_ROWS);
  const cut = t.rows.length - rows.length;
  const text = (r: ExportValue[]) => t.columns.map((c, i) => exportText(c.kind, r[i], { grouped: true }));
  const cells = rows.map(text);
  const footer = t.footer ? text(t.footer) : null;
  // Column widths from the longest text (first 300 rows), scaled to the page
  const avail = PAGE[0] - 2 * M;
  const natural = t.columns.map((c, i) =>
    Math.min(
      220,
      Math.max(
        strong.widthOfTextAtSize(drawable(strong, c.label), SIZE),
        ...cells.slice(0, 300).map((r) => font.widthOfTextAtSize(drawable(font, r[i] ?? ''), SIZE)),
        24,
      ) + 8,
    ),
  );
  const total = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((w) => (w * avail) / Math.max(total, avail));
  const right = t.columns.map((c) => ['count', 'number', 'money', 'rate'].includes(c.kind));

  const pages: ReturnType<PDFDocument['addPage']>[] = [];
  let page = doc.addPage(PAGE);
  pages.push(page);
  let y = PAGE[1] - M;
  page.drawText(drawable(strong, t.title), { x: M, y: y - 14, size: 14, font: strong, color: INK });
  y -= 30;
  const sub = [
    t.subtitle,
    `Made ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    t.asOf ? `data as of ${new Date(t.asOf).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  page.drawText(fit(font, sub, avail), { x: M, y, size: 8, font, color: MUTED });
  y -= 12;
  for (const n of [
    ...(t.notes ?? []),
    ...(cut ? [`The first ${PDF_MAX_ROWS} of ${t.rows.length} rows; export XLSX or CSV for every row.`] : []),
  ]) {
    page.drawText(fit(font, n, avail), { x: M, y, size: 8, font, color: INK });
    y -= 12;
  }
  y -= 6;

  const drawRow = (values: string[], f: PDFFont, band: boolean) => {
    if (band) page.drawRectangle({ x: M, y: y - 3, width: avail, height: ROW, color: BAND });
    let x = M;
    values.forEach((v, i) => {
      const w = widths[i] ?? 40;
      const s = fit(f, v, w - 6);
      const tw = f.widthOfTextAtSize(s, SIZE);
      page.drawText(s, { x: right[i] ? x + w - 3 - tw : x + 3, y, size: SIZE, font: f, color: INK });
      x += w;
    });
    y -= ROW;
  };
  const header = () => {
    drawRow(
      t.columns.map((c) => c.label),
      strong,
      true,
    );
    page.drawLine({
      start: { x: M, y: y + ROW - 3 },
      end: { x: M + avail, y: y + ROW - 3 },
      thickness: 0.5,
      color: RULE,
    });
  };
  header();
  cells.forEach((r, i) => {
    if (y < M + ROW) {
      page = doc.addPage(PAGE);
      pages.push(page);
      y = PAGE[1] - M;
      header();
    }
    drawRow(r, font, i % 2 === 1);
  });
  if (footer) {
    if (y < M + ROW) {
      page = doc.addPage(PAGE);
      pages.push(page);
      y = PAGE[1] - M;
    }
    page.drawLine({
      start: { x: M, y: y + ROW - 2 },
      end: { x: M + avail, y: y + ROW - 2 },
      thickness: 0.5,
      color: RULE,
    });
    drawRow(footer, strong, false);
  }
  if (!rows.length) page.drawText('Nothing in this period.', { x: M, y, size: 9, font, color: MUTED });
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(label, {
      x: PAGE[0] - M - font.widthOfTextAtSize(label, 7),
      y: M / 2,
      size: 7,
      font,
      color: MUTED,
    });
  });
  return doc.save();
}

/** A safe file name part. */
export function fileStem(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'report'
  );
}

export async function exportBytes(t: ExportTable, format: ExportFormat): Promise<Uint8Array> {
  if (format === 'csv') return Buffer.from(tableCsv(t), 'utf8');
  if (format === 'xlsx') return tableXlsx(t);
  return tablePdf(t);
}

export async function exportResponse(t: ExportTable, format: ExportFormat, stem: string): Promise<Response> {
  const bytes = await exportBytes(t, format);
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': CONTENT_TYPES[format],
      'Content-Disposition': `attachment; filename="${fileStem(stem)}.${format}"`,
      'Cache-Control': 'no-store',
    },
  });
}
