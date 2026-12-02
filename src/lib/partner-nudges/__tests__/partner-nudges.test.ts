import { describe, it, expect, beforeAll } from "vitest";
import { nextAction } from "@/lib/post-funding/steps";
import { makeUnsubscribeToken } from "@/lib/post-funding/unsubscribe";
import { PARTNER_NUDGE_STEPS, partnerFirstName } from "../steps";
import { makePartnerUnsubscribeToken, verifyPartnerUnsubscribeToken } from "../unsubscribe";
import { generate_partner_nudge_email_html } from "@/lib/email";

const DAY = 86_400_000;
const lastDeal = new Date("2026-01-01T15:00:00Z");
const at = (days: number) => new Date(lastDeal.getTime() + days * DAY);
const run = (days: number, done: number[] = []) => nextAction(lastDeal, new Set(done), at(days), PARTNER_NUDGE_STEPS);
const ID = "11111111-2222-3333-4444-555555555555";

beforeAll(() => {
  process.env.CRON_SECRET ??= "test-secret";
});

describe("partner nudge schedule", () => {
  it("is 3 steps on days 60, 90, 120", () => {
    expect(PARTNER_NUDGE_STEPS.map((s) => [s.step, s.day])).toEqual([[1, 60], [2, 90], [3, 120]]);
  });

  it("waits until day 60, then sends each step inside its window", () => {
    expect(run(59)).toMatchObject({ kind: "wait", step: 1 });
    expect(run(60)).toEqual({ kind: "send", step: 1, skip: [] });
    expect(run(95, [1])).toEqual({ kind: "send", step: 2, skip: [] });
    expect(run(149, [1, 2])).toEqual({ kind: "send", step: 3, skip: [] });
    expect(run(150, [1, 2, 3])).toEqual({ kind: "done", skip: [] });
  });

  it("never sends late: closed windows are skipped", () => {
    expect(run(100)).toEqual({ kind: "send", step: 2, skip: [1] });
    expect(run(200)).toEqual({ kind: "done", skip: [1, 2, 3] });
  });
});

describe("partner unsubscribe token", () => {
  it("round-trips, and is not interchangeable with a client token", () => {
    expect(verifyPartnerUnsubscribeToken(makePartnerUnsubscribeToken(ID))).toBe(ID);
    expect(verifyPartnerUnsubscribeToken(makeUnsubscribeToken(ID))).toBeNull();
    expect(verifyPartnerUnsubscribeToken(`${ID}.forged`)).toBeNull();
  });
});

describe("partner nudge email", () => {
  it("greets by first name and escapes it exactly once", () => {
    expect(partnerFirstName("Dr. Jane Smith, CPA")).toBe("Jane");
    expect(partnerFirstName("")).toBe("there");
    const html = generate_partner_nudge_email_html({
      step: 1,
      partner_name: "<b>Tom</b> & Co",
      partner_email: "t@example.com",
      unsubscribe_url: "https://vault.example/unsubscribe/partner/x",
      one_click_unsubscribe_url: "https://vault.example/api/unsubscribe/partner/x",
    });
    expect(html).toContain("Hi &lt;b&gt;Tom&lt;/b&gt;,");
    expect(html).not.toContain("<b>Tom</b>");
    expect(html).not.toContain("&amp;lt;");
  });
});
