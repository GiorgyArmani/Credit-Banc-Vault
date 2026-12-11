"use client";

import { useState, useTransition } from "react";
import {
  retryAffiliatePayout,
  markPayoutDelivered,
  cancelAffiliatePayout,
  reopenAffiliatePayout,
  revealPayoutClaimLink,
} from "../actions";

// Same control recipes as /admin/referral-partners: navy ink, hairlines, mint focus.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const BTN = `inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-cb-navy text-white hover:bg-cb-navy/90`;
const BTN_SECONDARY = `${BTN} border border-black/10 bg-white text-cb-navy hover:bg-slate-50`;
const BTN_GHOST = `${BTN} text-slate-600 hover:bg-black/5 hover:text-cb-navy`;
const BTN_DANGER_GHOST = `${BTN} text-red-700 hover:bg-red-50`;

export function PayoutActions({
  payoutId,
  status,
  held = false,
  releaseAt,
}: {
  payoutId: string;
  status: string;
  /** Stopped by a guardrail and never attempted — releasing it spends money. */
  held?: boolean;
  /** When the worker is allowed to create the gift card. */
  releaseAt?: string | null;
}) {
  const [isPending, startTransition] = useTransition();

  if (status === "sent" || status === "delivered") {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={isPending}
          onClick={() => startTransition(async () => { await markPayoutDelivered(payoutId); })}
          className={BTN_SECONDARY}
        >
          Mark delivered
        </button>
        <ClaimLinkButton payoutId={payoutId} />
      </div>
    );
  }

  // Paid for, claim link still being minted by Giftronaut. Nothing to send and
  // nothing to cancel — the worker finishes it on its next pass. The only useful
  // control is a manual nudge, which just re-polls the existing order.
  if (status === "awaiting_link") {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={isPending}
          onClick={() => startTransition(async () => { await retryAffiliatePayout(payoutId); })}
          className={BTN_SECONDARY}
        >
          {isPending ? "Checking…" : "Check for link"}
        </button>
        <ClaimLinkButton payoutId={payoutId} />
      </div>
    );
  }

  // Cancelling used to be the end of the road: processAffiliatePayout refuses a
  // canceled row even for an admin, and UNIQUE(client_vault_id) stops the funded
  // hook ever creating a replacement. A deal cancelled by mistake, or genuinely
  // re-funded after the fact, needed a hand-written DB edit. Reopening puts it
  // back in the queue with a fresh 24h gate.
  if (status === "canceled") {
    const reopen = () => {
      if (
        !window.confirm(
          "Reopen this canceled payout? It re-enters the queue and sends in 24h if the deal still verifies as funded."
        )
      )
        return;
      startTransition(async () => { await reopenAffiliatePayout(payoutId); });
    };

    return (
      <button type="button" disabled={isPending} onClick={reopen} className={BTN_SECONDARY}>
        {isPending ? "Reopening…" : "Reopen"}
      </button>
    );
  }

  // Still inside the 24h gate: the worker will send it on its own, so the
  // primary action here is the one that stops it. Sending early is possible but
  // deliberately the quieter button — it throws away the recovery window.
  const waiting = !held && status !== "failed" && !!releaseAt && new Date(releaseAt) > new Date();

  const send = () => {
    const prompt = held
      ? "Release this held payout and send the gift card now?"
      : waiting
        ? "Send this gift card now, before the 24h review window closes?"
        : "Retry sending this gift card?";
    if (!window.confirm(prompt)) return;
    startTransition(async () => { await retryAffiliatePayout(payoutId); });
  };

  const cancel = () => {
    if (!window.confirm("Cancel this payout? No gift card will be created.")) return;
    startTransition(async () => { await cancelAffiliatePayout(payoutId); });
  };

  return (
    <div className="flex items-center gap-2">
      {/* While waiting, Cancel is the action that matters, so Send now stays secondary. */}
      <button
        type="button"
        disabled={isPending}
        onClick={send}
        className={waiting ? BTN_SECONDARY : BTN_PRIMARY}
      >
        {isPending ? "Sending…" : held ? "Release & send" : waiting ? "Send now" : "Retry send"}
      </button>
      <button type="button" disabled={isPending} onClick={cancel} className={BTN_DANGER_GHOST}>
        Cancel
      </button>
    </div>
  );
}

/**
 * Fetch and show the gift card's claim link on demand.
 *
 * The link is never rendered with the row: a reward link carries no recipient
 * OTP, so it is a bearer instrument, and a payouts table is exactly the kind of
 * screen that gets shared. This makes revealing it a deliberate act, for the
 * case where our email bounced and someone has to hand the link over.
 */
function ClaimLinkButton({ payoutId }: { payoutId: string }) {
  const [isPending, startTransition] = useTransition();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (link) {
    return (
      <div className="flex max-w-xs flex-col gap-1">
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className={`truncate rounded text-xs text-cb-navy underline decoration-black/20 underline-offset-4 transition-colors hover:decoration-cb-navy ${FOCUS}`}
        >
          {link}
        </a>
        <button
          type="button"
          onClick={() => navigator.clipboard?.writeText(link)}
          className={`self-start rounded text-xs font-medium text-slate-600 transition-colors hover:text-cb-navy ${FOCUS}`}
        >
          Copy
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            const res = await revealPayoutClaimLink(payoutId);
            if (res.success && res.link) setLink(res.link);
            else setError(res.error ?? "No claim link");
          })
        }
        className={BTN_GHOST}
      >
        {isPending ? "…" : "Claim link"}
      </button>
      {error && <span className="max-w-xs text-xs text-red-700">{error}</span>}
    </div>
  );
}
