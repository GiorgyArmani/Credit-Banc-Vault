import { describe, expect, it } from "vitest";
import { compute_reports, type ReportInput, type VaultRow } from "./reports";

const NOW = new Date("2026-12-11T12:00:00Z");
const RANGE = { from: new Date("2026-11-11T00:00:00Z"), to: NOW };
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

const vault = (id: string, over: Partial<VaultRow> = {}): VaultRow => ({
  id, user_id: `u-${id}`, client_name: id, company_name: `${id} LLC`, advisor_id: "a1", advisor_name: "Ana",
  created_at: ago(20), capital_requested: 100_000, referral_partner_id: null, affiliate_lead_id: null, iso_partner_id: null, lead_source: null, lead_source_detail: null, ...over,
});

const base = (): ReportInput => ({
  vaults: [], advisors: [{ id: "a1", first_name: "Ana", last_name: "Diaz", is_external: false, external_advisor_id: null, referral_partner_id: null }],
  history: [], deals: [], assignments: [], requests: [], uploads: [],
});

describe("compute_reports", () => {
  it("credits a funded round to its advisor and lead source with the round's amount", () => {
    const input = base();
    input.vaults = [vault("v1", { referral_partner_id: "rp1" }), vault("v2", { created_at: ago(5) })];
    input.history = [{ client_vault_id: "v1", status: "funded", created_at: ago(2), funding_deal_id: "d1" }];
    input.deals = [{ id: "d1", funded_amount: 60_000, client_vault_id: "v1" }];
    const r = compute_reports(input, RANGE, NOW);
    expect(r.advisors[0]).toMatchObject({ name: "Ana Diaz", new_files: 2, funded: 1, funded_amount: 60_000, live: 1, win_rate: 1, median_days_to_fund: 18 });
    expect(r.lead_sources.find((s) => s.source === "Referral Partner")).toMatchObject({ new_files: 1, funded: 1, funded_amount: 60_000 });
    expect(r.lead_sources.find((s) => s.source === "No source recorded")).toMatchObject({ new_files: 1, funded: 0 });
  });

  it("counts a file under its recorded lead source, by platform for social media, with no-source last", () => {
    const input = base();
    input.vaults = [
      vault("v1"),
      vault("v2", { lead_source: "social_media", lead_source_detail: "Facebook" }),
      vault("v3", { lead_source: "social_media", lead_source_detail: "Facebook" }),
      vault("v4", { lead_source: "other", lead_source_detail: "trade show" }),
      // What staff recorded beats what the file's links imply.
      vault("v5", { lead_source: "email", referral_partner_id: "rp1" }),
    ];
    const rows = compute_reports(input, RANGE, NOW).lead_sources.map((s) => [s.source, s.new_files]);
    expect(rows).toEqual([["Social Media — Facebook", 2], ["Email", 1], ["Other", 1], ["No source recorded", 1]]);
  });

  it("lists stuck files, lenders not answering and docs owed, skipping answered and silent requests", () => {
    const input = base();
    input.vaults = [vault("v1", { created_at: ago(40) })];
    input.history = [{ client_vault_id: "v1", status: "under_review", created_at: ago(20), funding_deal_id: null }];
    input.assignments = [
      { client_id: "v1", lender_name: "Credibly ", status: "submitted", admin_review: "pending", submitted_at: ago(9), responded_at: null },
      { client_id: "v1", lender_name: "Fundkite", status: "submitted", admin_review: "pending", submitted_at: ago(2), responded_at: null },
    ];
    input.requests = [
      { user_id: "u-v1", business_profile_id: "b1", requested_at: ago(10), requested_via: "advisor", code: "bank_statements" },
      { user_id: "u-v1", business_profile_id: "b1", requested_at: ago(10), requested_via: "advisor", code: "voided_check" },
      { user_id: "u-v1", business_profile_id: "b1", requested_at: ago(10), requested_via: "staff_silent_slot", code: "tax_return" },
    ];
    input.uploads = [{ user_id: "u-v1", doc_code: "voided_check", category: null, status: "ready", business_profile_id: "b1", upload_date: ago(25) }];
    const r = compute_reports(input, RANGE, NOW);
    expect(r.stuck_in_stage).toEqual([expect.objectContaining({ vault_id: "v1", stage: "under_review", days: 20 })]);
    expect(r.lenders_waiting).toEqual([expect.objectContaining({ lender: "Credibly", days: 9 })]);
    expect(r.docs_owed).toEqual([expect.objectContaining({ vault_id: "v1", docs: 1, days: 10 })]);
  });

  it("rolls lender results up per lender, ignoring case and admin-removed rows", () => {
    const input = base();
    input.vaults = [vault("v1")];
    input.assignments = [
      { client_id: "v1", lender_name: "Credibly", status: "approved_by_lender", admin_review: "pending", submitted_at: ago(10), responded_at: ago(8) },
      { client_id: "v1", lender_name: "credibly", status: "declined_by_lender", admin_review: "pending", submitted_at: ago(10), responded_at: ago(6) },
      { client_id: "v1", lender_name: "Credibly", status: "submitted", admin_review: "rejected", submitted_at: ago(10), responded_at: null },
    ];
    const [l] = compute_reports(input, RANGE, NOW).lenders;
    expect(l).toMatchObject({ lender: "Credibly", submitted: 2, approved: 1, declined: 1, waiting: 0, approval_rate: 0.5, median_days_to_answer: 3 });
  });
});
