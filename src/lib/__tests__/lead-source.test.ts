import { describe, expect, it } from "vitest";
import { formatLeadSource, parseLeadSource } from "../lead-source";

describe("parseLeadSource", () => {
  it("stores nothing when no source was sent", () => {
    expect(parseLeadSource(undefined, "Facebook")).toEqual({ ok: true, lead_source: null, lead_source_detail: null });
  });

  it("rejects a source that is not on the list", () => {
    expect(parseLeadSource("billboard", null).ok).toBe(false);
  });

  it("needs a known platform for social media", () => {
    expect(parseLeadSource("social_media", "").ok).toBe(false);
    expect(parseLeadSource("social_media", "TikTok").ok).toBe(false);
    expect(parseLeadSource("social_media", "LinkedIn")).toEqual({ ok: true, lead_source: "social_media", lead_source_detail: "LinkedIn" });
  });

  it("keeps free text only for Other", () => {
    expect(parseLeadSource("other", "  trade show ")).toEqual({ ok: true, lead_source: "other", lead_source_detail: "trade show" });
    expect(parseLeadSource("other", "")).toEqual({ ok: true, lead_source: "other", lead_source_detail: null });
    expect(parseLeadSource("email", "Facebook")).toEqual({ ok: true, lead_source: "email", lead_source_detail: null });
  });
});

describe("formatLeadSource", () => {
  it("joins the label and the detail", () => {
    expect(formatLeadSource("social_media", "Facebook")).toBe("Social Media — Facebook");
    expect(formatLeadSource("website_search", null)).toBe("Website/Search");
    expect(formatLeadSource(null, null)).toBe("");
  });
});
