// src/app/api/advisor/clients/[id]/businesses/[bid]/deals/route.ts
//
// POST — open the next funding round for a business (repeat financing).
//
// Why this exists: every funding writer used to resolve "the deal" as the
// business's single funding_deals row and UPDATE it, so a client's second
// financing silently erased the first one's lender, amount, term and date. A
// round is now an explicit object: this endpoint creates the new row and pins
// the closing round's lender submissions to it. Documents carry over untouched.
//
// Guards: admin / underwriting, or the client's advisor (owner or follower) —
// including an external partner advisor working their own deal.
// The business must belong to the client, and its current round must be funded
// — a business with an open round doesn't need a new one.

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidatePath } from "next/cache";
import {
  getActiveDeal,
  getDealsForBusiness,
  isDealFunded,
  startNewFundingRound,
} from "@/lib/funding-deals";
import { recordPipelineTransition } from "@/lib/pipeline-core";
import { ptlSwitch, startPtlFlow, PTL_MIXED_NOTE } from "@/lib/ptl-flow";
import {
  slackPostMessage,
  getUwUserIds,
  getApproverUserIds,
  resolveAdvisorSlackId,
  formatMentions,
} from "@/lib/slack-api";
import type { FundingDeal } from "@/lib/funding-deals";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLIENT_API_ROLES, isScopedAdvisorRole } from "@/lib/auth/roles";

function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "not set";
  return `$${Math.round(Number(n)).toLocaleString("en-US")}`;
}

/**
 * Posts the new round into the client's Slack deal channel.
 *
 * The round number is derived from display_order: rounds are created at
 * max(display_order) + 1 starting from 0, so order + 1 IS the round number.
 * Never throws — the caller has already created the round, and a Slack outage
 * must not turn that into a failed request.
 */
async function announceNewRound(args: {
  admin: SupabaseClient;
  clientVaultId: string;
  companyName: string | null;
  deal: FundingDeal;
  previousDeal: FundingDeal | null;
  actorUserId: string;
  carriedLenders: string[];
}): Promise<void> {
  const { admin, clientVaultId, companyName, deal, previousDeal, actorUserId, carriedLenders } = args;

  const { data: clientRow } = await admin
    .from("client_data_vault")
    .select("client_name, slack_channel_id, advisors!client_data_vault_advisor_id_fkey(email)")
    .eq("id", clientVaultId)
    .maybeSingle();

  const channelId = (clientRow as any)?.slack_channel_id as string | null;
  // No channel means this file never had one minted — nothing to announce into.
  if (!channelId) return;

  const { data: actor } = await admin
    .from("users")
    .select("first_name, last_name")
    .eq("id", actorUserId)
    .maybeSingle();
  const actorName = actor
    ? `${(actor as any).first_name ?? ""} ${(actor as any).last_name ?? ""}`.trim()
    : "";

  const advisor = (clientRow as any)?.advisors;
  const advisorEmail = (Array.isArray(advisor) ? advisor[0] : advisor)?.email ?? null;
  const mentions = formatMentions([
    ...getUwUserIds(),
    ...getApproverUserIds(),
    resolveAdvisorSlackId(advisorEmail),
  ]);

  const roundNo = (deal.display_order ?? 0) + 1;
  const label = companyName || (clientRow as any)?.client_name || "this client";
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://vault.creditbanc.io";

  const lines: string[] = [
    `${mentions ? mentions + " " : ""}🔁 *Round ${roundNo} opened* for *${label}*${actorName ? ` by ${actorName}` : ""}.`,
    `• Asking: *${money(deal.capital_requested)}*${deal.proposed_loan_type ? ` · ${deal.proposed_loan_type}` : ""}`,
  ];

  // The prior round's outcome is the context that makes a renewal readable —
  // and it's the record that used to be destroyed by a second funding.
  if (previousDeal?.funded_at) {
    const closedOn = new Date(previousDeal.funded_at).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    lines.push(
      `• Previous round: funded *${money(previousDeal.funded_amount)}*` +
        `${previousDeal.lender_funded ? ` by ${previousDeal.lender_funded}` : ""}` +
        `${previousDeal.funded_term ? ` · ${previousDeal.funded_term}` : ""} · ${closedOn}`
    );
  }

  lines.push(`• Every document already on file carried over to this round.`);
  if (carriedLenders.length > 0) {
    lines.push(`• Lenders carried over, ready to submit: ${carriedLenders.join(", ")}`);
  }
  lines.push(`${baseUrl}/admin/clients/${clientVaultId}`);

  await slackPostMessage(channelId, lines.join("\n"));
}

/**
 * Shared gate: authenticates, role-checks, and proves the business belongs to
 * the client. Returns the admin client and the resolved rows, or a response to
 * hand straight back.
 */
async function authorize(clientVaultId: string, businessProfileId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false as const, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }

  const { data: userRow } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  const role = userRow?.role;
  if (!role || !(CLIENT_API_ROLES as readonly string[]).includes(role)) {
    return { ok: false as const, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }

  const admin = createAdminClient();

  const { data: client } = await admin
    .from("client_data_vault")
    .select("id, advisor_id, user_id")
    .eq("id", clientVaultId)
    .maybeSingle();
  if (!client) {
    return { ok: false as const, response: NextResponse.json({ error: "Client not found" }, { status: 404 }) };
  }

  // Advisor access gate (admin + underwriting skip it — they work every file).
  // External partner advisors are scoped here exactly like staff advisors.
  if (isScopedAdvisorRole(role)) {
    const { data: me } = await admin
      .from("advisors")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (!me) {
      return { ok: false as const, response: NextResponse.json({ error: "Advisor profile missing" }, { status: 403 }) };
    }

    const isOwner = client.advisor_id === me.id;
    const { data: follower } = await admin
      .from("client_followers")
      .select("id")
      .eq("client_vault_id", clientVaultId)
      .eq("advisor_id", me.id)
      .maybeSingle();

    if (!isOwner && !follower) {
      return { ok: false as const, response: NextResponse.json({ error: "Access denied" }, { status: 403 }) };
    }
  }

  const { data: business } = await admin
    .from("business_profiles")
    .select("id, client_vault_id, company_name")
    .eq("id", businessProfileId)
    .maybeSingle();

  if (!business) {
    return { ok: false as const, response: NextResponse.json({ error: "Business not found" }, { status: 404 }) };
  }
  if (business.client_vault_id !== clientVaultId) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Business does not belong to this client" }, { status: 400 }),
    };
  }

  return { ok: true as const, admin, client, business, user, role };
}

// GET — every funding round for this business, newest first, each with the
// lenders it was shopped to and what they said. Drives the rounds card on the
// client detail pages.
//
// The lender rows ride along on this response rather than getting their own
// endpoint: they are meaningless without the rounds to hang them on (the round
// NUMBER is derived from position in this same ordered list), and two requests
// racing each other could render lenders against a stale set of rounds.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; bid: string }> }
) {
  const { id: clientVaultId, bid: businessProfileId } = await params;

  const gate = await authorize(clientVaultId, businessProfileId);
  if (!gate.ok) return gate.response;

  const deals = await getDealsForBusiness(gate.admin, businessProfileId);

  // Scoped by client, then narrowed to this business OR unattributed. Legacy
  // rows carry neither a business nor a round (see the retire note in POST);
  // dropping them would hide most of the history that exists today.
  const { data: lenders, error: lenderErr } = await gate.admin
    .from("client_lender_assignments")
    .select(
      "id, lender_name, specialty, tier_label, status, response_notes, funding_deal_id, business_profile_id, assigned_at, submitted_at, responded_at, admin_review, decision"
    )
    .eq("client_id", clientVaultId)
    .or(`business_profile_id.eq.${businessProfileId},business_profile_id.is.null`)
    .order("assigned_at", { ascending: false });

  if (lenderErr) {
    // Never fail the rounds list over the lender panel — the card's primary
    // job is the round history, and an empty lender list degrades to the
    // pre-existing behaviour rather than a broken page.
    console.error("deals GET: lender assignments read failed:", lenderErr);
  }

  return NextResponse.json({ success: true, deals, lenders: lenders ?? [] });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; bid: string }> }
) {
  const { id: clientVaultId, bid: businessProfileId } = await params;

  const gate = await authorize(clientVaultId, businessProfileId);
  if (!gate.ok) return gate.response;
  const { admin, client, business, user, role } = gate;

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    /* an empty body is valid — everything below is optional */
  }

  const closingDeal = await getActiveDeal(admin, businessProfileId);
  if (closingDeal && !isDealFunded(closingDeal)) {
    return NextResponse.json(
      {
        error:
          "This business already has an open funding round. Fund or close it before starting another.",
      },
      { status: 409 }
    );
  }

  const numericOrNull = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(String(v).replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) ? n : null;
  };

  const opened = await startNewFundingRound(admin, businessProfileId, {
    capital_requested: numericOrNull(body.capital_requested),
    proposed_loan_type: body.proposed_loan_type || null,
    loan_purpose: body.loan_purpose || null,
  });

  if (!opened.deal) {
    return NextResponse.json({ error: opened.error }, { status: 500 });
  }
  const newDeal = opened.deal;

  // ── Documents carry over — nothing is retired or re-requested ───────────
  // Every document and approval the business already has stays on the file
  // for the new round. A repeat client's paperwork is usually the same as
  // last time, and hiding it meant asking them for documents we already
  // hold. Staff request anything that needs refreshing (e.g. newer bank
  // statements) from the vault, like any other extra request.

  // ── Retire the closing round's lender submissions ───────────────────────
  if (closingDeal) {
    // This is what makes the deal track work: every lender we went to, and
    // everything they said, gets pinned to the round it happened in at the
    // moment the next one opens.
    //
    // A lender response belongs to the file it was given on, always. Rows
    // written since 20260902 already
    // carry their own funding_deal_id and are skipped by the NULL filter.
    //
    // business_profile_id is NULL on older rows (8 in prod at the time of
    // writing), so those are matched by client_id alone. That is only ambiguous
    // for a client with more than one business — 3 vaults out of 179 — and the
    // alternative is leaving them unattributed forever, which is worse: they
    // would then show under every future round.
    const { error: lenderErr, count: retiredLenders } = await admin
      .from("client_lender_assignments")
      .update({ funding_deal_id: closingDeal.id }, { count: "exact" })
      .eq("client_id", clientVaultId)
      .is("funding_deal_id", null)
      .or(`business_profile_id.eq.${businessProfileId},business_profile_id.is.null`);
    if (lenderErr) {
      console.error("startNewRound: failed to retire lender assignments:", lenderErr);
    } else if (retiredLenders) {
      console.info(`startNewRound: retired ${retiredLenders} lender assignments to the closing round`);
    }
  }

  // ── Carry the chosen lenders into the new round ─────────────────────────
  // Lenders are usually worked again on the next round. The ones staff ticked
  // join it ready to submit; every other lender stays behind as history, so
  // the Lenders tab opens with only what was carried.
  const carryIds: string[] = Array.isArray(body.carry_lender_ids)
    ? body.carry_lender_ids.filter((v: unknown): v is string => typeof v === "string").slice(0, 100)
    : [];
  const carriedNames: string[] = [];
  let carryWarning: string | null = null;
  if (carryIds.length > 0) {
    // Only rows of THIS client and business that were actually on the file:
    // a matcher-rejected or admin-removed lender is never carried.
    const { data: sources, error: readErr } = await admin
      .from("client_lender_assignments")
      .select("lender_name, specialty, tier_label, payment_type, min_funding, max_funding, source")
      .in("id", carryIds)
      .eq("client_id", clientVaultId)
      .eq("decision", "approved")
      .neq("admin_review", "rejected")
      .or(`business_profile_id.eq.${businessProfileId},business_profile_id.is.null`)
      .order("assigned_at", { ascending: false });

    const now = new Date().toISOString();
    const seen = new Set<string>();
    const rows = (sources ?? [])
      .filter((s) => {
        const key = `${s.lender_name}|${s.specialty ?? ""}|${s.tier_label ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((s) => ({
        ...s,
        client_id: clientVaultId,
        business_profile_id: businessProfileId,
        funding_deal_id: newDeal.id,
        decision: "approved",
        status: "pending",
        admin_review: "approved",
        admin_reviewed_at: now,
        admin_review_notes: "Carried over from the previous funding round",
        assigned_at: now,
        created_at: now,
        updated_at: now,
      }));

    const { error: insertErr } = rows.length
      ? await admin.from("client_lender_assignments").insert(rows)
      : { error: null };
    if (readErr || insertErr) {
      console.error("startNewRound: failed to carry lenders:", readErr ?? insertErr);
      carryWarning = "The round opened, but the lenders could not be carried over. Add them from the Lenders tab.";
    } else {
      carriedNames.push(...rows.map((r) => r.lender_name as string));
    }
  }

  // ── Put the client back on the board ────────────────────────────────────
  // Written through pipeline-core rather than updateLoanStatus: this runs in an
  // API route where the actor is already resolved, and the status is fixed by
  // the route (never caller-supplied).
  const transition = await recordPipelineTransition({
    clientVaultId,
    newStatus: "documents_requested",
    note: `New funding round opened for ${business.company_name || "business"}`,
    actorUserId: user.id,
    actorRole: role,
    fundingDealId: newDeal.id,
  });
  if (!transition.success) {
    console.error("startNewRound: pipeline transition failed:", transition.error);
  }

  // ── Announce it in the deal's Slack channel ─────────────────────────────
  // A repeat file re-entering the pipeline is exactly the event UW would
  // otherwise learn about by noticing documents appear. Best-effort: Slack
  // being down must never fail the round that was already created.
  try {
    await announceNewRound({
      admin,
      clientVaultId,
      companyName: business.company_name ?? null,
      deal: newDeal,
      previousDeal: opened.previous,
      actorUserId: user.id,
      carriedLenders: carriedNames,
    });
  } catch (err) {
    console.error("startNewRound: Slack announcement failed (non-fatal):", err);
  }

  // ── Personal Term Loan ──────────────────────────────────────────────────
  // A round opened as PTL when the previous one was not gets the PTL
  // application and documents, exactly like a loan type edited to PTL. A
  // PTL → PTL renewal sends nothing new, like any other renewal: nothing is
  // re-signed and documents carry over. Last, once the round can no longer
  // fail; the request below repeats the stage move above, which is a no-op.
  const ptl = ptlSwitch(opened.previous?.proposed_loan_type, newDeal.proposed_loan_type);
  const ptlNotice =
    ptl === "mixed"
      ? PTL_MIXED_NOTE
      : ptl === "start"
        ? await startPtlFlow(admin, {
            clientId: clientVaultId,
            userId: client.user_id,
            businessProfileId,
            dealId: newDeal.id,
          })
        : null;

  revalidatePath(`/advisor/dashboard/clients/${clientVaultId}`);
  revalidatePath(`/underwriting/dashboard/clients/${clientVaultId}`);
  revalidatePath(`/admin/clients/${clientVaultId}`);

  return NextResponse.json({
    success: true,
    deal: newDeal,
    carried_lenders: carriedNames.length,
    ...(carryWarning ? { warning: carryWarning } : {}),
    ...(ptlNotice ? { notice: ptlNotice } : {}),
  });
}
