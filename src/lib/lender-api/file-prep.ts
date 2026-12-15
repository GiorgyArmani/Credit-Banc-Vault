// src/lib/lender-api/file-prep.ts
//
// Server-only. A PDF over a lender's per-file limit is split into parts that
// fit, so UW never has to cut a file by hand. Used by prepareOutboundDocuments
// for every provider that declares `maxFileBytes`. (Spreadsheets already reach
// this point as PDFs: the watermark step converts them.)

import { PDFDocument } from "@cantoo/pdf-lib";

/**
 * Split a PDF into page ranges that each save under `maxBytes`. A part that
 * still comes out too big is split again; a single page over the limit can't
 * be helped, so that throws.
 */
export async function splitPdf(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array[]> {
  const source = await PDFDocument.load(bytes, { password: "" });
  const indices = source.getPageIndices();

  async function build(pages: number[]): Promise<Uint8Array[]> {
    const part = await PDFDocument.create();
    for (const page of await part.copyPages(source, pages)) part.addPage(page);
    const out = await part.save();
    if (out.length <= maxBytes) return [out];
    if (pages.length === 1) throw new Error("A single page is over the size limit");
    const half = Math.ceil(pages.length / 2);
    return [...(await build(pages.slice(0, half))), ...(await build(pages.slice(half)))];
  }

  // First guess: as many parts as the size says, with 10% headroom for the
  // resources (fonts, images) each part has to carry its own copy of.
  const count = Math.min(indices.length, Math.ceil(bytes.length / (maxBytes * 0.9)));
  const per = Math.ceil(indices.length / count);
  const out: Uint8Array[] = [];
  for (let i = 0; i < indices.length; i += per) out.push(...(await build(indices.slice(i, i + per))));
  return out;
}

/** `Loan Agreement.pdf` → `Loan Agreement (part 1 of 2).pdf`. */
export function partFilename(filename: string, index: number, count: number): string {
  return `${filename.trim().replace(/\.pdf$/i, "")} (part ${index + 1} of ${count}).pdf`;
}
