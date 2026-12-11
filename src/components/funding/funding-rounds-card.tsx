"use client";

// src/components/funding/funding-rounds-card.tsx
//
// The repeat-financing surface. Lists every funding round this business has
// had — each with the lender, amount, term and date it closed on — and opens
// the next one.
//
// This card is the answer to "do we lose the past funding story?". Before
// rounds existed, a second financing UPDATEd the single funding_deals row and
// the first deal's outcome was gone; the only trace was a free-text internal
// note. Each round is now its own row, and this is where they're read back.

import { useCallback, useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, Loader2, PlusCircle, RefreshCw, Trophy } from "lucide-react";
import { toast } from "@/lib/toast";
import { useDocumentPackages } from "@/hooks/use-document-packages";
import clsx from "clsx";
import {
  LENDER_STATUS_LABEL,
  groupByRound,
  noteSnippet,
  type LenderAssignmentRow,
  type LenderStatus,
} from "@/lib/lender-history";

interface Deal {
  id: string;
  display_order: number | null;
  created_at: string;
  capital_requested: number | null;
  proposed_loan_type: string | null;
  lender_funded: string | null;
  funded_amount: number | null;
  funded_term: string | null;
  funded_at: string | null;
}

interface Props {
  clientId: string;
  businessProfileId: string | null;
  /** Staff only. Clients never see the rounds card. */
  canStartRound?: boolean;
  /** Called after a round is opened so the host page can refetch documents. */
  onRoundStarted?: () => void;
}

function money(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "—";
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

/** Verdict → pill colour. Declines are amber, not red: a decline is ordinary. */
const LENDER_PILL: Record<LenderStatus, string> = {
  pending: "bg-slate-100 text-slate-500",
  submitted: "bg-sky-100 text-sky-700",
  pending_stips: "bg-amber-50 text-amber-700",
  approved_by_lender: "bg-emerald-100 text-emerald-700",
  declined_by_lender: "bg-amber-100 text-amber-800",
  funded: "bg-emerald-600 text-white",
};

/** Whole days between two instants, or null when either end is missing. */
function days_between(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from) return null;
  const start = new Date(from).getTime();
  const end = to ? new Date(to).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.floor((end - start) / 86_400_000));
}

function short_date(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function FundingRoundsCard({
  clientId,
  businessProfileId,
  canStartRound = false,
  onRoundStarted,
}: Props) {
  const [deals, set_deals] = useState<Deal[]>([]);
  // Every lender this business was shopped to, across all rounds. Grouped
  // client-side so the round number stays derived from one ordered list.
  const [lenders, set_lenders] = useState<LenderAssignmentRow[]>([]);
  const [expanded_round, set_expanded_round] = useState<string | null>(null);
  const [loading, set_loading] = useState(false);
  const [open, set_open] = useState(false);
  const [starting, set_starting] = useState(false);
  const [amount, set_amount] = useState("");
  // Same shape as the client / add-business pickers: multi-select from the
  // canonical product list, stored as a comma-joined string on the deal.
  const [loan_types, set_loan_types] = useState<string[]>([]);
  // Lender rows ticked to join the next round (ids of their latest assignment).
  const [carry_ids, set_carry_ids] = useState<Set<string>>(new Set());
  // Lender row being closed out as declined from a past round.
  const [declining_id, set_declining_id] = useState<string | null>(null);
  // Built-in loan types plus any added on the Loan Types page.
  const { loanTypes: loan_type_options } = useDocumentPackages();

  function toggle_loan_type(type: string) {
    set_loan_types((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  }

  // A past round's unanswered lender is dead weight: the working list only
  // shows the current round, so this is the one place it can be closed out.
  async function mark_declined(id: string) {
    set_declining_id(id);
    try {
      const res = await fetch(`/api/lender-assignments/${id}/response`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "declined_by_lender" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not mark the lender declined.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not mark the lender declined.");
    } finally {
      set_declining_id(null);
    }
  }

  const load = useCallback(async () => {
    if (!businessProfileId) {
      set_deals([]);
      return;
    }
    set_loading(true);
    try {
      const res = await fetch(
        `/api/advisor/clients/${clientId}/businesses/${businessProfileId}/deals`
      );
      const data = await res.json();
      if (res.ok && data.success) {
        set_deals((data.deals ?? []) as Deal[]);
        set_lenders((data.lenders ?? []) as LenderAssignmentRow[]);
      }
    } catch (err) {
      console.error("load funding rounds error:", err);
    } finally {
      set_loading(false);
    }
  }, [clientId, businessProfileId]);

  useEffect(() => {
    load();
  }, [load]);

  // deals arrive newest-first, so the first entry is the round being worked.
  const current = deals[0] ?? null;
  const current_is_funded = !!current?.funded_at;
  const has_history = deals.length > 1 || current_is_funded;

  // The card used to hide on a first-time file with an open round, because a
  // single "Round 1 · in progress" line said nothing the page didn't already.
  // It now also carries the lender track, so it earns its place as soon as
  // there is a lender on the file — which is exactly when underwriting starts
  // reaching for the spreadsheet.
  const has_lenders = lenders.length > 0;
  // Round id → its lenders. groupByRound owns the legacy-NULL rule so the card
  // and the match tool cannot disagree about which round an old row belongs to.
  const lender_groups = new Map(
    groupByRound(lenders, deals).map((g) => [g.deal_id, g.rows])
  );
  // Lenders that can be carried into the next round: one entry per program
  // (lenders arrive newest-first, so the latest verdict wins), minus anything
  // the matcher rejected or an admin removed — those were never on the file.
  const carry_candidates: LenderAssignmentRow[] = [];
  const seen_programs = new Set<string>();
  for (const l of lenders) {
    if (l.decision === "rejected" || l.admin_review === "rejected") continue;
    const key = `${l.lender_name}|${l.specialty ?? ""}|${l.tier_label ?? ""}`;
    if (seen_programs.has(key)) continue;
    seen_programs.add(key);
    carry_candidates.push(l);
  }

  if (!businessProfileId || (!has_history && !has_lenders && !loading)) return null;

  function toggle_carry(id: string, on: boolean) {
    set_carry_ids((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function start_round() {
    if (!businessProfileId) return;
    set_starting(true);
    try {
      const res = await fetch(
        `/api/advisor/clients/${clientId}/businesses/${businessProfileId}/deals`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            capital_requested: amount.trim() || null,
            proposed_loan_type: loan_types.length > 0 ? loan_types.join(", ") : null,
            carry_lender_ids: Array.from(carry_ids),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        toast.error(data?.error || "Failed to start the funding round");
        return;
      }
      const carried = Number(data.carried_lenders) || 0;
      toast.success(
        `New round opened · documents on file carried over` +
          (carried > 0 ? ` · ${carried} lender${carried === 1 ? "" : "s"} carried over` : "")
      );
      // The round exists either way; a failed lender carry must still be seen.
      if (data.warning) toast.error(data.warning);
      // What the PTL flow sent to the client (or could not) for this round.
      if (data.notice) toast.warning(data.notice, { duration: 8000 });
      set_open(false);
      set_amount("");
      set_loan_types([]);
      await load();
      onRoundStarted?.();
    } catch (err) {
      console.error("start funding round error:", err);
      toast.error("An unexpected error occurred");
    } finally {
      set_starting(false);
    }
  }

  return (
    <>
      <div className="border border-slate-100 rounded-[2rem] bg-white shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-50">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-emerald-500" />
            <h3 className="text-[11px] font-black uppercase tracking-widest text-slate-500">
              Funding Rounds
            </h3>
          </div>
          {canStartRound && current_is_funded && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                set_amount("");
                // Pre-tick the previous round's products — a renewal is usually
                // the same shape of money. The list is comma-joined on the deal;
                // only values still in the canonical list are re-selected.
                const previous = (current?.proposed_loan_type ?? "")
                  .split(",")
                  .map((t) => t.trim())
                  .filter((t) => loan_type_options.includes(t));
                set_loan_types(previous);
                // Pre-tick the lenders that said yes last time — the ones a
                // renewal normally goes back to. Everything else is opt-in.
                set_carry_ids(
                  new Set(
                    carry_candidates
                      .filter((l) => l.status === "approved_by_lender" || l.status === "funded")
                      .map((l) => l.id)
                  )
                );
                set_open(true);
              }}
              className="h-8 rounded-lg text-[9px] font-black uppercase tracking-widest border-emerald-200 text-emerald-700 hover:bg-emerald-50"
            >
              <PlusCircle className="w-3.5 h-3.5 mr-1.5" />
              New Round
            </Button>
          )}
        </div>

        {loading && deals.length === 0 ? (
          <div className="py-8 text-center">
            <Loader2 className="h-4 w-4 text-emerald-500 animate-spin mx-auto" />
          </div>
        ) : (
          <div className="divide-y divide-slate-50">
            {deals.map((d, idx) => {
              // deals are newest-first; round 1 is the last element.
              const round_no = deals.length - idx;
              // Only the newest round is worked; an older one's open
              // submissions can no longer be answered from the file.
              const round_closed = idx > 0;
              const funded = !!d.funded_at;
              const round_lenders = lender_groups.get(d.id) ?? [];
              const is_open = expanded_round === d.id;
              const declined_count = round_lenders.filter(
                (l) => l.status === "declined_by_lender"
              ).length;
              return (
                <div key={d.id}>
                <div className="px-5 py-3.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-800">Round {round_no}</span>
                      <span
                        className={clsx(
                          "text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full",
                          funded
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-amber-100 text-amber-700"
                        )}
                      >
                        {funded ? "Funded" : "In progress"}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 truncate">
                      {funded ? (
                        <>
                          {d.lender_funded || "Lender not recorded"}
                          {d.funded_term ? ` · ${d.funded_term}` : ""} · {short_date(d.funded_at)}
                        </>
                      ) : (
                        <>
                          Asking {money(d.capital_requested)}
                          {d.proposed_loan_type ? ` · ${d.proposed_loan_type}` : ""} · opened{" "}
                          {short_date(d.created_at)}
                        </>
                      )}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={clsx(
                        "text-sm font-black",
                        funded ? "text-emerald-600" : "text-slate-300"
                      )}
                    >
                      {funded ? money(d.funded_amount) : money(d.capital_requested)}
                    </p>
                    <p className="text-[9px] font-bold uppercase tracking-widest text-slate-300">
                      {funded ? "Funded" : "Requested"}
                    </p>
                  </div>
                </div>

                {/* The lender track for this round. Collapsed by default: on a
                    file with four rounds the expanded lists would bury the
                    round summaries that make the card scannable. */}
                {round_lenders.length > 0 && (
                  <div className="px-5 pb-3.5 -mt-1">
                    <button
                      type="button"
                      onClick={() => set_expanded_round(is_open ? null : d.id)}
                      aria-expanded={is_open}
                      className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-emerald-700 transition-colors"
                    >
                      <ChevronDown
                        className={clsx(
                          "w-3 h-3 transition-transform",
                          is_open && "rotate-180"
                        )}
                      />
                      {round_lenders.length} lender{round_lenders.length === 1 ? "" : "s"}
                      {declined_count > 0 ? ` · ${declined_count} declined` : ""}
                    </button>

                    {is_open && (
                      <ul className="mt-2 space-y-1.5">
                        {round_lenders.map((l) => {
                          const status = l.status as LenderStatus;
                          // Awaiting: how long it has been out. Answered: how
                          // long it took. Both are what the spreadsheet's date
                          // columns were actually for.
                          const unanswered_closed =
                            round_closed && (status === "submitted" || status === "pending_stips");
                          const waiting =
                            status === "submitted" && !unanswered_closed ? days_between(l.submitted_at, null) : null;
                          const turnaround =
                            l.responded_at ? days_between(l.submitted_at, l.responded_at) : null;
                          const note = noteSnippet(l.response_notes, 160);
                          return (
                            <li
                              key={l.id}
                              className={clsx(
                                "rounded-lg border px-3 py-2",
                                l.admin_review === "rejected"
                                  ? "border-slate-200 bg-slate-50 opacity-60"
                                  : "border-slate-100 bg-white"
                              )}
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-[12px] font-bold text-slate-800">
                                  {l.lender_name}
                                  {l.specialty ? (
                                    <span className="font-medium text-slate-400">
                                      {" · "}
                                      {l.specialty}
                                    </span>
                                  ) : null}
                                </span>
                                <span
                                  className={clsx(
                                    "text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full",
                                    LENDER_PILL[status] ?? "bg-slate-100 text-slate-500"
                                  )}
                                >
                                  {l.admin_review === "rejected"
                                    ? "Removed"
                                    : unanswered_closed
                                      ? "No answer — round closed"
                                      : LENDER_STATUS_LABEL[status] ?? status}
                                </span>
                                {unanswered_closed && canStartRound && l.admin_review !== "rejected" && (
                                  <button
                                    type="button"
                                    onClick={() => mark_declined(l.id)}
                                    disabled={declining_id !== null}
                                    className="text-[10px] font-bold text-amber-800 underline underline-offset-2 hover:text-amber-900 disabled:opacity-50"
                                  >
                                    {declining_id === l.id ? "Saving…" : "Mark declined"}
                                  </button>
                                )}
                              </div>
                              {note && (
                                <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                                  {note}
                                </p>
                              )}
                              <p className="mt-1 text-[10px] text-slate-400">
                                {l.submitted_at
                                  ? `Sent ${short_date(l.submitted_at)}`
                                  : `Added ${short_date(l.assigned_at ?? null)}`}
                                {waiting !== null ? ` · ${waiting}d waiting` : ""}
                                {turnaround !== null
                                  ? ` · answered in ${turnaround}d`
                                  : l.responded_at
                                    ? ` · answered ${short_date(l.responded_at)}`
                                    : ""}
                              </p>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={(o) => { if (!starting) set_open(o); }}>
        {/* Wider than the default so the 18 product chips wrap to a few rows
            instead of a tall column; capped + scrollable on short screens. */}
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Start a new funding round</DialogTitle>
            <DialogDescription>
              Opens a fresh deal for this business. The previous round keeps its funded
              amount, lender and date — nothing is overwritten. Every document already
              on file carries over to the new round, so the client isn&apos;t asked again.
              Request anything that needs refreshing (like newer bank statements) from
              the vault.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="round-amount">Amount requested</Label>
              <Input
                id="round-amount"
                value={amount}
                onChange={(e) => set_amount(e.target.value)}
                placeholder="e.g. 250000"
                inputMode="numeric"
              />
            </div>
            <div className="grid gap-2">
              <Label>Product type</Label>
              <div className="flex flex-wrap gap-1.5">
                {loan_type_options.map((type) => {
                  const selected = loan_types.includes(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => toggle_loan_type(type)}
                      className={clsx(
                        "px-3 py-1.5 rounded-full text-[11px] font-bold border transition-colors",
                        selected
                          ? "bg-emerald-500 text-white border-emerald-500"
                          : "bg-white text-slate-600 border-slate-200 hover:border-emerald-300 hover:text-emerald-700"
                      )}
                    >
                      {type}
                    </button>
                  );
                })}
              </div>
              {loan_types.length > 0 && (
                <p className="text-[11px] font-bold text-emerald-600">
                  Selected: {loan_types.join(" · ")}
                </p>
              )}
            </div>
            {carry_candidates.length > 0 && (
              <div className="grid gap-2">
                <Label>Lenders to carry over ({carry_ids.size} selected)</Label>
                <p className="text-[11px] text-slate-500">
                  Ticked lenders join the new round ready to submit. The rest stay in the
                  previous round&apos;s history and can still be added later.
                </p>
                <ul className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                  {carry_candidates.map((l) => {
                    const status = l.status as LenderStatus;
                    return (
                      <li key={l.id}>
                        <label className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-slate-50">
                          <Checkbox
                            checked={carry_ids.has(l.id)}
                            onCheckedChange={(c) => toggle_carry(l.id, c === true)}
                          />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-bold text-slate-800">
                            {l.lender_name}
                            {l.specialty ? (
                              <span className="font-medium text-slate-400"> · {l.specialty}</span>
                            ) : null}
                          </span>
                          <span
                            className={clsx(
                              "shrink-0 text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full",
                              LENDER_PILL[status] ?? "bg-slate-100 text-slate-500"
                            )}
                          >
                            {LENDER_STATUS_LABEL[status] ?? status}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => set_open(false)} disabled={starting}>
              Cancel
            </Button>
            <Button
              onClick={start_round}
              disabled={starting}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {starting ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Opening…
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4 mr-2" />
                  Open round
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
