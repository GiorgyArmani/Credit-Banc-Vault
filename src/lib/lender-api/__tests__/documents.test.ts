// src/lib/lender-api/__tests__/documents.test.ts
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/share-links", () => ({
  loadGroupsByBusiness: vi.fn(),
  groupScopedCategoryLabel: vi.fn(),
  filterToExistingObjects: vi.fn(),
}));

import { outboundFilename, providerDocCode, selectSubmittable, type DocumentRow } from "@/lib/lender-api/documents";

const row = (o: Partial<DocumentRow>): DocumentRow => ({
  id: "d1",
  name: "stmt.pdf",
  custom_label: null,
  doc_code: "business_bank_statements",
  category: null,
  business_profile_id: "bp-1",
  funding_deal_id: null,
  status: "ready",
  document_group_id: null,
  storage_path: "user-1/stmt.pdf",
  type: "application/pdf",
  ...o,
});

const base = {
  businessProfileId: "bp-1",
  labelFor: (code: string) => code.toUpperCase(),
  tagsForDocCode: (code: string | null) => (code === "business_bank_statements" ? ["bank_statement"] : []),
};

describe("selectSubmittable", () => {
  it("keeps this business across every funding round, drops rejected and other business", () => {
    const docs = selectSubmittable({
      ...base,
      approvals: [],
      rows: [
        row({ id: "keep-carry", funding_deal_id: null }),
        row({ id: "keep-round", funding_deal_id: "deal-2" }),
        row({ id: "old-round", funding_deal_id: "deal-1" }),
        row({ id: "rejected", status: "rejected" }),
        row({ id: "other-biz", business_profile_id: "bp-9" }),
        row({ id: "dl-any-biz", doc_code: "drivers_license", business_profile_id: "bp-9" }),
        row({ id: "no-code", doc_code: null, category: null }),
      ],
    });
    expect(docs.map((d) => d.id).sort()).toEqual(["dl-any-biz", "keep-carry", "keep-round", "old-round"]);
  });

  it("preselects categories approved for this business, in any round", () => {
    const docs = selectSubmittable({
      ...base,
      approvals: [
        { doc_code: "business_bank_statements", business_profile_id: "bp-1", funding_deal_id: "deal-2" },
        { doc_code: "voided_check", business_profile_id: "bp-1", funding_deal_id: "deal-1" },
        { doc_code: "tax_returns", business_profile_id: "bp-9", funding_deal_id: null },
      ],
      rows: [
        row({ id: "stmt" }),
        row({ id: "check", doc_code: "voided_check" }),
        row({ id: "tax", doc_code: "tax_returns" }),
      ],
    });
    expect(Object.fromEntries(docs.map((d) => [d.id, d.preselected]))).toEqual({ stmt: true, check: true, tax: false });
  });

  it("sends our lender version as the application and stands the client-signed one down", () => {
    const args = {
      ...base,
      tagsForDocCode: (code: string | null) => (code === "funding_application" ? ["Application"] : []),
      approvals: [{ doc_code: "funding_application", business_profile_id: "bp-1", funding_deal_id: null }],
    };
    const signed = row({ id: "signed", doc_code: "funding_application" });
    const lender = row({ id: "lender", doc_code: "funding_application_lenders" });

    const both = Object.fromEntries(selectSubmittable({ ...args, rows: [signed, lender] }).map((d) => [d.id, d]));
    expect(both.lender).toMatchObject({ preselected: true, application: true, tags: ["Application"] });
    expect(both.signed).toMatchObject({ preselected: false, application: true });

    // With no lender version on file the approved client-signed one still goes.
    const [alone] = selectSubmittable({ ...args, rows: [signed] });
    expect(alone.preselected).toBe(true);
    expect(providerDocCode("funding_application_lenders")).toBe("funding_application");
    expect(providerDocCode("voided_check")).toBe("voided_check");
  });

  it("flags unstampable files and attaches provider tags and labels", () => {
    const [docx] = selectSubmittable({
      ...base,
      approvals: [],
      rows: [row({ id: "x", name: "notes.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })],
    });
    expect(docx).toMatchObject({ stampable: false, tags: ["bank_statement"], label: "BUSINESS_BANK_STATEMENTS", file_name: "notes.docx" });
  });

  it("marks a spreadsheet as sent stamped (it goes out as a PDF)", () => {
    const [xlsx] = selectSubmittable({
      ...base,
      approvals: [],
      rows: [row({ id: "x", name: "pnl.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })],
    });
    expect(xlsx).toMatchObject({ stampable: true });
  });

  it("sends the original spreadsheet to a lender that takes .xlsx", () => {
    const [xlsx] = selectSubmittable({
      ...base,
      approvals: [],
      acceptsSpreadsheets: true,
      rows: [row({ id: "x", name: "pnl.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })],
    });
    expect(xlsx).toMatchObject({ stampable: false });
  });

  it("offers Lender Documentation only to the lender its group names", () => {
    const groupNames: Record<string, string> = { g_newity: "Newity", g_fora: "Fora" };
    const rows = [
      row({ id: "newity-coi", doc_code: "lender_documentation", document_group_id: "g_newity" }),
      row({ id: "fora-app", doc_code: "lender_documentation", document_group_id: "g_fora" }),
      row({ id: "unsorted", doc_code: "lender_documentation", document_group_id: null }),
      row({ id: "stmt" }),
    ];
    const pick = (lenderName: string) =>
      selectSubmittable({
        ...base,
        approvals: [],
        rows,
        lenderName,
        groupNameFor: (g) => (g ? groupNames[g] ?? null : null),
      })
        .map((d) => d.id)
        .sort();

    expect(pick("Newity Business Loans")).toEqual(["newity-coi", "stmt"]);
    // "Fora" must not leak to Forward Financing just because it is a prefix of a word.
    expect(pick("Forward Financing")).toEqual(["stmt"]);
    expect(pick("Fora Financial")).toEqual(["fora-app", "stmt"]);
  });
});

describe("outboundFilename", () => {
  it("uses the custom label, forces .pdf when stamped, strips path characters", () => {
    expect(outboundFilename({ custom_label: "Chase / Jan", name: "a.png" }, true)).toBe("Chase - Jan.pdf");
    expect(outboundFilename({ custom_label: null, name: "pnl.xlsx" }, false)).toBe("pnl.xlsx");
    expect(outboundFilename({ custom_label: "Statement.PDF", name: "x.pdf" }, true)).toBe("Statement.pdf");
  });

  it("keeps the original extension when an unstamped file's custom label has none", () => {
    expect(outboundFilename({ custom_label: "Chase Jan", name: "pnl.xlsx" }, false)).toBe("Chase Jan.xlsx");
    expect(outboundFilename({ custom_label: "Report.docx", name: "x.xlsx" }, false)).toBe("Report.docx");
    expect(outboundFilename({ custom_label: "Chase Jan", name: "noext" }, false)).toBe("Chase Jan");
    expect(outboundFilename({ custom_label: "Chase Jan", name: "a.png" }, true)).toBe("Chase Jan.pdf");
  });
});
