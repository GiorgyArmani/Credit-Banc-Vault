import { describe, expect, it } from "vitest";
import { withDownloadName } from "@/lib/signed-download-url";

describe("withDownloadName", () => {
  it("keeps & # ? in the filename instead of truncating it", () => {
    const url = withDownloadName("https://x.supabase.co/storage/v1/object/sign/b/p.pdf?token=abc", "Profit & Loss #2?.pdf");
    const parsed = new URL(url);
    expect(parsed.searchParams.get("token")).toBe("abc");
    expect(parsed.searchParams.get("download")).toBe("Profit & Loss #2?.pdf");
    expect(parsed.hash).toBe("");
  });
});
