// src/lib/spreadsheet-to-pdf.ts
//
// Server-only. An .xlsx/.xlsm workbook as a plain table PDF, so a spreadsheet
// can be stamped and sent like every other document (see watermark.ts). Lenders
// and UW read the figures; colours and merged cells are not carried.

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import readXlsxFile from "read-excel-file/node";

/** Spreadsheets we can render. Decided by MIME or extension (renamed uploads keep their MIME). */
export function isSpreadsheet(mime: string | null | undefined, name: string): boolean {
  return (mime || "").toLowerCase().includes("spreadsheetml") || /\.(xlsx|xlsm)$/i.test(name);
}

export async function spreadsheetToPdf(bytes: Uint8Array): Promise<Uint8Array> {
  const sheets = await readXlsxFile(Buffer.from(bytes));
  return sheetsToPdf(sheets.map((s) => ({ name: s.sheet, rows: s.data })));
}

type Cell = unknown;
export interface SheetToRender {
  name: string;
  rows: Cell[][];
}

const PAGE_W = 792; // US Letter, landscape
const PAGE_H = 612;
const MARGIN = 36;
const MAX_FONT = 9;
const MIN_FONT = 5;
const CELL_PAD = 6;
const MAX_COL_W = 220;

function cellText(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  // Helvetica only encodes WinAnsi; anything else would throw mid-render.
  return String(value).replace(/[^\x20-\x7E -ÿ]/g, "?");
}

function fit(text: string, font: PDFFont, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let t = text;
  while (t.length > 0 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

/**
 * Every sheet as a plain table: one header line per sheet, rows paginated,
 * numbers right-aligned. Formatting (colours, merged cells) is not carried —
 * lenders read the figures.
 * shortcut: a sheet wider than the page at 5pt truncates its cells with "...";
 * split columns across pages if a lender ever needs those wide sheets whole.
 */
export async function sheetsToPdf(sheets: SheetToRender[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const usable = PAGE_W - 2 * MARGIN;

  const nonEmpty = sheets
    .map((s) => ({ name: s.name, rows: s.rows.filter((r) => r.some((c) => cellText(c) !== "")) }))
    .filter((s) => s.rows.length > 0);
  if (nonEmpty.length === 0) throw new Error("This workbook has no readable data");

  for (const sheet of nonEmpty) {
    const text = sheet.rows.map((r) => r.map(cellText));
    const cols = Math.max(...text.map((r) => r.length));
    const natural = Array.from({ length: cols }, (_, c) =>
      Math.min(MAX_COL_W, Math.max(12, ...text.map((r) => font.widthOfTextAtSize(r[c] ?? "", MAX_FONT))) + CELL_PAD),
    );
    const total = natural.reduce((a, b) => a + b, 0);
    const size = Math.max(MIN_FONT, Math.min(MAX_FONT, (MAX_FONT * usable) / total));
    const widths = natural.map((w) => w * Math.min(1, usable / total));
    const lineH = size * 1.6;

    let y = 0;
    const startPage = (): PDFPage => {
      const p = pdf.addPage([PAGE_W, PAGE_H]);
      p.drawText(cellText(sheet.name) || "Sheet", { x: MARGIN, y: PAGE_H - MARGIN, size: 11, font: bold });
      y = PAGE_H - MARGIN - 22;
      return p;
    };
    let page = startPage();

    text.forEach((row, r) => {
      if (y < MARGIN) page = startPage();
      let x = MARGIN;
      row.forEach((value, c) => {
        const w = widths[c];
        const shown = fit(value, r === 0 ? bold : font, size, w - CELL_PAD);
        const numeric = typeof sheet.rows[r][c] === "number";
        const tw = (r === 0 ? bold : font).widthOfTextAtSize(shown, size);
        page.drawText(shown, {
          x: numeric ? x + w - CELL_PAD / 2 - tw : x + CELL_PAD / 2,
          y,
          size,
          font: r === 0 ? bold : font,
          color: rgb(0.1, 0.1, 0.1),
        });
        x += w;
      });
      page.drawLine({
        start: { x: MARGIN, y: y - size * 0.45 },
        end: { x: MARGIN + widths.reduce((a, b) => a + b, 0), y: y - size * 0.45 },
        thickness: 0.3,
        color: rgb(0.8, 0.8, 0.8),
      });
      y -= lineH;
    });
  }

  return pdf.save();
}
