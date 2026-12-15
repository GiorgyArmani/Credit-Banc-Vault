import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { isSpreadsheet, sheetsToPdf } from "../spreadsheet-to-pdf";
import { isStampable } from "../watermark";

describe("sheetsToPdf", () => {
  it("renders every non-empty sheet, paginating long ones", async () => {
    const rows: unknown[][] = [["Account", "2025", "Date"]];
    for (let i = 0; i < 120; i++) rows.push([`Line ${i} — café`, 1234.567 * i, new Date(Date.UTC(2025, 0, 1))]);
    const bytes = await sheetsToPdf([{ name: "P&L", rows }, { name: "Empty", rows: [[null, ""]] }]);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it("refuses a workbook with no data", async () => {
    await expect(sheetsToPdf([{ name: "S", rows: [] }])).rejects.toThrow();
  });
});

describe("isSpreadsheet", () => {
  it("by extension or MIME, so a renamed upload still converts", () => {
    expect(isSpreadsheet(null, "2025 P&L.xlsx")).toBe(true);
    expect(isSpreadsheet("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Debt Schedule - Jorge")).toBe(true);
    expect(isSpreadsheet(null, "notes.docx")).toBe(false);
  });

  it("is not stampable, so share links keep serving the .xlsx", () => {
    expect(isStampable(null, "2025 P&L.xlsx")).toBe(false);
  });
});
