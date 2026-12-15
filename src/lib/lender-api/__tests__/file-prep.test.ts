import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { partFilename, splitPdf } from "../file-prep";

/** A PDF whose pages each carry a lot of drawing, so it has real weight to split. */
async function heavyPdf(pages: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([612, 792]);
    for (let i = 0; i < 400; i++) page.drawText(`page ${p} line ${i} ${"x".repeat(40)}`, { x: 10, y: (i % 70) * 10 + 10, size: 6 });
  }
  return pdf.save({ useObjectStreams: false });
}

describe("splitPdf", () => {
  it("cuts an oversized PDF into parts that each fit, keeping every page in order", async () => {
    const bytes = await heavyPdf(8);
    const max = Math.ceil(bytes.length / 3);
    const parts = await splitPdf(bytes, max);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    let pages = 0;
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(max);
      pages += (await PDFDocument.load(part)).getPageCount();
    }
    expect(pages).toBe(8);
  });

  it("refuses when a single page is over the limit", async () => {
    const bytes = await heavyPdf(1);
    await expect(splitPdf(bytes, 1000)).rejects.toThrow();
  });
});

describe("partFilename", () => {
  it("numbers the parts", () => {
    expect(partFilename("SBA Loan.pdf", 0, 2)).toBe("SBA Loan (part 1 of 2).pdf");
  });
});
