// src/app/admin/affiliates/page.tsx
//
// Admin overview of the affiliate program: every affiliate with their referral
// and funding counts, plus the payout ledger with retry/mark-delivered controls
// for the Giftronaut sends. Proxy already gates /admin to admins; we re-check
// defensively. Reads via the service role (affiliate tables are RLS-locked).
// A separate index — does NOT fork the canonical client detail route.

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PayoutActions } from "./_components/payout-actions";

export const dynamic = "force-dynamic";

const PAYOUT_LABELS: Record<string, string> = {
  queued: "Queued",
  pending: "Pending",
  // Paid for, but Giftronaut hasn't minted the claim URL yet. Says "Paid" and
  // not "Pending" on purpose: the money is gone, and an admin reading this row
  // must not think it can still be stopped.
  awaiting_link: "Paid — link pending",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  canceled: "Canceled",
};

// Ledger look, same recipes as /admin/reports.
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const TH = "pb-2 text-left text-xs font-medium text-slate-500";
const TH_NUM = "whitespace-nowrap pb-2 pl-3 text-right text-xs font-medium text-slate-500";
const TD = "py-2.5";
const TD_NUM = "py-2.5 pl-3 text-right tabular-nums";

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

/**
 * A payout the guardrails stopped: `hold_reason` is set, so the cron worker will
 * never auto-send it. It needs an admin decision, hence "Held" rather than the
 * routine "Queued".
 */
function isHeld(p: { status: string; hold_reason?: string | null }): boolean {
  return Boolean(p.hold_reason) && p.status !== "sent" && p.status !== "delivered" && p.status !== "canceled";
}

/** Still inside the 24h review window — the worker hasn't been allowed to send yet. */
function isWaiting(p: { status: string; hold_reason?: string | null; release_at?: string | null }): boolean {
  // awaiting_link is excluded: the money already left, so the "sends in Xh, you
  // can still cancel" affordance would be a lie.
  if (
    isHeld(p) ||
    p.status === "sent" ||
    p.status === "delivered" ||
    p.status === "canceled" ||
    p.status === "awaiting_link"
  )
    return false;
  return Boolean(p.release_at) && new Date(p.release_at as string) > new Date();
}

/** "in 14h" / "in 40m" — how long until the gift card is created. */
function untilRelease(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "any minute";
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 1) return `in ${hours}h`;
  return `in ${Math.max(1, Math.round(ms / 60_000))}m`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default async function AdminAffiliatesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).maybeSingle();
  if (me?.role !== "admin") redirect("/dashboard");

  const db = createAdminClient();

  const [{ data: affiliates }, { data: leads }, { data: payouts }] = await Promise.all([
    db.from("affiliates").select("id, referral_code, first_name, last_name, email, link_clicks, status, created_at").order("created_at", { ascending: false }),
    db.from("affiliate_leads").select("affiliate_id, status"),
    db.from("affiliate_payouts").select("id, affiliate_id, commission_amount, status, giftronaut_order_id, error, hold_reason, release_at, attempts, created_at, affiliates(first_name, last_name, email)").order("created_at", { ascending: false }),
  ]);

  const affRows = affiliates ?? [];
  const leadRows = leads ?? [];
  const payoutRows = payouts ?? [];

  // Per-affiliate aggregates.
  const referralsByAff = new Map<string, number>();
  for (const l of leadRows) {
    if (!l.affiliate_id) continue;
    referralsByAff.set(l.affiliate_id, (referralsByAff.get(l.affiliate_id) ?? 0) + 1);
  }
  const fundedByAff = new Map<string, number>();
  const paidByAff = new Map<string, number>();
  for (const p of payoutRows) {
    if (!p.affiliate_id) continue;
    // A canceled payout means the deal didn't actually fund (or was reverted
    // inside the review window) — it must not inflate the funded count.
    if (p.status !== "canceled") {
      fundedByAff.set(p.affiliate_id, (fundedByAff.get(p.affiliate_id) ?? 0) + 1);
    }
    // awaiting_link counts as paid too — the charge happened, only the claim
    // link is still being minted.
    if (p.status === "sent" || p.status === "delivered" || p.status === "awaiting_link") {
      paidByAff.set(p.affiliate_id, (paidByAff.get(p.affiliate_id) ?? 0) + Number(p.commission_amount || 0));
    }
  }

  const totalPaid = payoutRows
    .filter((p) => p.status === "sent" || p.status === "delivered" || p.status === "awaiting_link")
    .reduce((s, p) => s + Number(p.commission_amount || 0), 0);

  return (
    <div className="max-w-6xl mx-auto px-4 py-10 space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-cb-navy">Affiliate program</h1>
        <p className="mt-1 text-sm text-slate-600 tabular-nums">
          {affRows.length} affiliates · <span className="text-cb-emerald700">{fmtMoney(totalPaid)}</span> rewards paid
        </p>
      </header>

      {/* affiliates */}
      <section className={CARD}>
        <h2 className="mb-4 text-base font-semibold text-cb-navy">Affiliates</h2>
        {affRows.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">No affiliates yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-black/5">
                <tr>
                  <th className={TH}>Affiliate</th>
                  <th className={TH}>Code</th>
                  <th className={TH_NUM}>Clicks</th>
                  <th className={TH_NUM}>Referrals</th>
                  <th className={TH_NUM}>Funded</th>
                  <th className={TH_NUM}>Paid</th>
                  <th className={`${TH} pl-6`}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 text-cb-navy">
                {affRows.map((a) => (
                  <tr key={a.id}>
                    <td className={TD}>
                      <div className="font-medium">{[a.first_name, a.last_name].filter(Boolean).join(" ") || "—"}</div>
                      <div className="text-slate-500">{a.email}</div>
                    </td>
                    <td className={`${TD} font-mono text-xs text-slate-600`}>{a.referral_code}</td>
                    <td className={TD_NUM}>{a.link_clicks ?? 0}</td>
                    <td className={TD_NUM}>{referralsByAff.get(a.id) ?? 0}</td>
                    <td className={TD_NUM}>{fundedByAff.get(a.id) ?? 0}</td>
                    <td className={`${TD_NUM} ${(paidByAff.get(a.id) ?? 0) > 0 ? 'text-cb-emerald700' : 'text-slate-400'}`}>{fmtMoney(paidByAff.get(a.id) ?? 0)}</td>
                    <td className={`${TD} pl-6`}>
                      <span className="inline-flex items-center gap-2 text-slate-600">
                        <span
                          aria-hidden
                          className={`h-2 w-2 shrink-0 rounded-full ${a.status === "active" ? "bg-cb-mint" : "bg-slate-300"}`}
                        />
                        <span className="first-letter:uppercase">{a.status}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* payouts */}
      <section className={CARD}>
        <h2 className="mb-4 text-base font-semibold text-cb-navy">Payouts</h2>
        {payoutRows.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">No payouts yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-black/5">
                <tr>
                  <th className={TH}>Affiliate</th>
                  <th className={TH_NUM}>Amount</th>
                  <th className={`${TH} pl-6`}>Status</th>
                  <th className={TH}>Order</th>
                  <th className={TH}>Date</th>
                  <th className={TH}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 text-cb-navy">
                {payoutRows.map((p: any) => {
                  const aff = p.affiliates;
                  const held = isHeld(p);
                  const waiting = isWaiting(p);
                  return (
                    <tr key={p.id} className="align-top">
                      <td className={`${TD} pr-3`}>
                        <div className="font-medium">{aff ? [aff.first_name, aff.last_name].filter(Boolean).join(" ") : "—"}</div>
                        <div className="text-slate-500">{aff?.email}</div>
                      </td>
                      <td className={`${TD_NUM} text-cb-emerald700`}>{fmtMoney(Number(p.commission_amount || 0))}</td>
                      <td className={`${TD} pl-6 pr-3`}>
                        <span className="inline-flex items-center gap-2 whitespace-nowrap">
                          <span
                            aria-hidden
                            className={
                              "h-2 w-2 shrink-0 rounded-full " +
                              (p.status === "failed"
                                ? "bg-red-500"
                                : held
                                  ? "bg-amber-400"
                                  : p.status === "canceled"
                                    ? "bg-slate-300"
                                    : waiting
                                      ? "bg-amber-400"
                                      : "bg-cb-mint")
                            }
                          />
                          {held ? "Held" : PAYOUT_LABELS[p.status] ?? p.status}
                        </span>
                        {/* Why a payout is sitting unsent. A queued row is on the
                            24h clock and still cancellable, so say when it goes —
                            that window is the only chance to stop the money. */}
                        {waiting && (
                          <div className="mt-1 text-xs tabular-nums text-amber-700">
                            Sends {untilRelease(p.release_at)}
                          </div>
                        )}
                        {(p.hold_reason || p.error) && (
                          <div className="mt-1 max-w-xs text-xs text-slate-500">
                            {p.hold_reason || p.error}
                          </div>
                        )}
                      </td>
                      <td className={`${TD} pr-3 font-mono text-xs text-slate-500`}>{p.giftronaut_order_id || "—"}</td>
                      <td className={`${TD} pr-3 whitespace-nowrap tabular-nums text-slate-600`}>{fmtDate(p.created_at)}</td>
                      <td className={TD}>
                        <PayoutActions
                          payoutId={p.id}
                          status={p.status}
                          held={held}
                          releaseAt={p.release_at}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
