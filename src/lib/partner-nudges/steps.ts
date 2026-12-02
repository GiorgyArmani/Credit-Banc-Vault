// src/lib/partner-nudges/steps.ts
//
// Copy and timing for the referral-partner "haven't heard from you" emails,
// sent as Luigi to partners whose last Vault deal was 60 / 90 / 120 days ago.
// Each step may go out until the next one is due (the last gets 30 days), the
// same windows as the post-funding sequence — a step whose window closed is
// skipped, never sent late. See nextAction() in @/lib/post-funding/steps.
//
// DRAFT COPY — awaiting approval. Nothing sends until PARTNER_NUDGES_ENABLED=true.
// Plain text only (no markup): the HTML template escapes every paragraph.

export interface PartnerNudgeStep {
  step: number;
  /** Days after the partner's last deal. */
  day: number;
  subject: string;
  body: (firstName: string) => string[];
}

export const PARTNER_NUDGE_STEPS: PartnerNudgeStep[] = [
  {
    step: 1,
    day: 60,
    subject: "Quick check-in",
    body: (first) => [
      `Hi ${first},`,
      "It's been a couple of months since we last worked on a deal together, so I wanted to check in. How's business on your end?",
      "If any of your clients are looking at working capital, equipment financing, an SBA loan or a line of credit, I'm happy to take a look, even if it's just to tell them what they'd qualify for. We keep you posted every step of the way.",
      "Talk soon,",
    ],
  },
  {
    step: 2,
    day: 90,
    subject: "Anything I can help with?",
    body: (first) => [
      `Hi ${first},`,
      "Following up on my last note. Is there anything that would make it easier to send clients our way? A quick call, a one-pager you can forward, or an update on what lenders are approving right now?",
      "Just reply to this email and I'll take care of it.",
      "Best,",
    ],
  },
  {
    step: 3,
    day: 120,
    subject: "Here whenever you need us",
    body: (first) => [
      `Hi ${first},`,
      "I don't want to crowd your inbox, so this is my last note for now. Whenever a client needs funding, reply here or have them reach out, and I'll personally make sure they're looked after.",
      "Thanks for the partnership,",
    ],
  },
];

export function getNudgeStep(step: number): PartnerNudgeStep {
  const found = PARTNER_NUDGE_STEPS.find((s) => s.step === step);
  if (!found) throw new Error(`Unknown partner nudge step ${step}`);
  return found;
}

/** "Dr. Jane Q. Smith, CPA" → "Jane"; falls back to "there". */
export function partnerFirstName(name: string | null | undefined): string {
  const words = String(name ?? "").replace(/,.*$/, "").trim().split(/\s+/).filter(Boolean);
  const first = words.find((w) => !/^(dr|mr|mrs|ms)\.?$/i.test(w));
  return first ?? "there";
}
