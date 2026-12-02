// src/lib/partner-nudges/run.ts
//
// Daily run of the referral-partner nudges: for every partner with at least
// one Vault deal, work out which step (60 / 90 / 120 days after their last
// deal) is due and send it as Luigi. A new deal moves `last_deal_at`, which
// starts a fresh sequence on its own — the log is keyed by it.
//
// Same claim-before-send idempotence as the post-funding sequence: the log row
// is inserted first (UNIQUE partner + last_deal_at + step), a failed send
// deletes it so the next run retries.
//
// Requires migration 20261203_referral_partner_nudges.sql.

import type { SupabaseClient } from "@supabase/supabase-js";
import { send_partner_nudge_email } from "@/lib/email";
import { nextAction } from "@/lib/post-funding/steps";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { PARTNER_NUDGE_STEPS } from "./steps";
import { loadPartnerLastDeals } from "./last-deal";
import { partnerUnsubscribeUrls } from "./unsubscribe";

export interface PartnerNudgeResult {
  partnerId: string;
  name?: string;
  lastDealAt: string;
  step?: number;
  sent?: boolean;
  wouldSend?: boolean;
  skipped?: number[];
  nextStep?: number;
  nextDueAt?: string;
  skipReason?: string;
  error?: string;
}

interface PartnerRow {
  id: string;
  name: string | null;
  email: string | null;
  active: boolean | null;
  nudges_unsubscribed_at?: string | null;
}

export async function runPartnerNudges(
  db: SupabaseClient,
  opts: { dryRun?: boolean; asOf?: Date; onlyPartnerId?: string | null } = {}
): Promise<PartnerNudgeResult[]> {
  const dryRun = !!opts.dryRun;
  const now = dryRun && opts.asOf ? opts.asOf : new Date();
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://vault.creditbanc.io";

  const lastDeals = await loadPartnerLastDeals(db);
  const ids = [...lastDeals.keys()].filter((id) => !opts.onlyPartnerId || id === opts.onlyPartnerId);
  if (!ids.length) return [];

  // "*": nudges_unsubscribed_at arrives with the migration; a missing column
  // must not hide every partner.
  const { data: partners, error: partnerErr } = await db.from("referral_partners").select("*").in("id", ids);
  if (partnerErr) throw new Error(`load partners: ${partnerErr.message}`);

  const { data: log, error: logErr } = await fetchAllRows<{ referral_partner_id: string; last_deal_at: string; step: number }>(
    () =>
      db
        .from("referral_partner_nudges")
        .select("referral_partner_id, last_deal_at, step")
        .in("referral_partner_id", ids)
        .order("id")
  );
  if (logErr) throw new Error(`load referral_partner_nudges (migration 20261203 applied?): ${logErr.message}`);
  const recorded = new Map<string, Set<number>>();
  for (const r of log) {
    const key = `${r.referral_partner_id}|${Date.parse(r.last_deal_at)}`;
    recorded.set(key, (recorded.get(key) ?? new Set<number>()).add(r.step));
  }

  const results: PartnerNudgeResult[] = [];
  for (const p of (partners ?? []) as PartnerRow[]) {
    const lastDealAt = lastDeals.get(p.id)!;
    const result: PartnerNudgeResult = { partnerId: p.id, name: p.name ?? undefined, lastDealAt };
    results.push(result);

    try {
      if (!p.active) {
        result.skipReason = "inactive";
        continue;
      }
      if (p.nudges_unsubscribed_at) {
        result.skipReason = "unsubscribed";
        continue;
      }
      const email = String(p.email ?? "").trim();
      if (!email.includes("@")) {
        result.skipReason = "no_email";
        continue;
      }

      const done = recorded.get(`${p.id}|${Date.parse(lastDealAt)}`) ?? new Set<number>();
      const action = nextAction(new Date(lastDealAt), done, now, PARTNER_NUDGE_STEPS);
      if (action.skip.length) result.skipped = action.skip;

      if (!dryRun && action.skip.length) {
        const { error } = await db.from("referral_partner_nudges").upsert(
          action.skip.map((step) => ({ referral_partner_id: p.id, last_deal_at: lastDealAt, step, status: "skipped" })),
          { onConflict: "referral_partner_id,last_deal_at,step", ignoreDuplicates: true }
        );
        if (error) throw new Error(`record skipped steps: ${error.message}`);
      }

      if (action.kind === "wait") {
        result.nextStep = action.step;
        result.nextDueAt = action.dueAt.toISOString();
        continue;
      }
      if (action.kind === "done") continue;

      result.step = action.step;
      if (dryRun) {
        result.wouldSend = true;
        continue;
      }

      const { data: claim, error: claimErr } = await db
        .from("referral_partner_nudges")
        .insert({ referral_partner_id: p.id, last_deal_at: lastDealAt, step: action.step, status: "sent", recipient_email: email })
        .select("id")
        .single();
      if (claimErr) {
        if (claimErr.code === "23505") {
          result.skipReason = "already_claimed";
          continue;
        }
        throw new Error(`claim step: ${claimErr.message}`);
      }

      try {
        const urls = partnerUnsubscribeUrls(p.id, appUrl);
        await send_partner_nudge_email({
          step: action.step,
          partner_name: p.name ?? "",
          partner_email: email,
          unsubscribe_url: urls.page,
          one_click_unsubscribe_url: urls.oneClick,
        });
        result.sent = true;
      } catch (sendErr) {
        await db.from("referral_partner_nudges").delete().eq("id", claim.id);
        throw sendErr;
      }
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
      console.error(`[partner-nudges] partner ${p.id} failed:`, err);
    }
  }
  return results;
}
