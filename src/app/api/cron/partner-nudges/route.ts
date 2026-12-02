// src/app/api/cron/partner-nudges/route.ts
//
// Daily sweep for the referral-partner "haven't heard from you" emails. All the
// logic is in src/lib/partner-nudges/ — this route is auth + params + summary.
//
// Same conventions as /api/cron/post-funding-emails:
//   ?dry=1             → resolve everything, send and record nothing
//   ?partnerId=<uuid>  → restrict to one partner
//   ?asOf=<ISO date>   → pretend it's that date (DRY RUN ONLY)
//
// KILL SWITCH: live sends need PARTNER_NUDGES_ENABLED=true. Until the copy is
// approved every run is forced to a dry run, so the schedule can be checked
// without anything going out.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runPartnerNudges } from "@/lib/partner-nudges/run";
import { secretsMatch } from "@/lib/secret-compare";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isAuthorized(req: Request): boolean {
  if (process.env.NODE_ENV === "development") return true;
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    console.error("[cron/partner-nudges] CRON_SECRET is not set in env");
    return false;
  }
  return secretsMatch(req.headers.get("authorization"), `Bearer ${expected}`);
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const enabled = process.env.PARTNER_NUDGES_ENABLED === "true";
  const dryRun = url.searchParams.get("dry") === "1" || !enabled;
  const asOfParam = url.searchParams.get("asOf");
  const asOf = asOfParam && dryRun ? new Date(asOfParam) : undefined;
  if (asOf && Number.isNaN(asOf.getTime())) {
    return NextResponse.json({ error: "Invalid asOf date" }, { status: 400 });
  }

  const ranAt = new Date();
  try {
    const results = await runPartnerNudges(createAdminClient(), {
      dryRun,
      asOf,
      onlyPartnerId: url.searchParams.get("partnerId"),
    });
    return NextResponse.json({
      ok: true,
      enabled,
      dryRun,
      ranAt: ranAt.toISOString(),
      evaluatedAt: (asOf ?? ranAt).toISOString(),
      scanned: results.length,
      sent: results.filter((r) => r.sent).length,
      wouldSend: results.filter((r) => r.wouldSend).length,
      errored: results.filter((r) => r.error).length,
      results,
    });
  } catch (err) {
    console.error("[cron/partner-nudges] run failed:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "unknown" }, { status: 500 });
  }
}
