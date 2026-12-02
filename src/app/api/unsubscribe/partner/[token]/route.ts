// src/app/api/unsubscribe/partner/[token]/route.ts
//
// RFC 8058 one-click unsubscribe for the referral-partner check-ins: the
// target of their List-Unsubscribe header. Humans use /unsubscribe/partner/[token].

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { unsubscribePartner, verifyPartnerUnsubscribeToken } from "@/lib/partner-nudges/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const partnerId = verifyPartnerUnsubscribeToken(token);
  if (!partnerId) return NextResponse.json({ error: "Invalid token" }, { status: 400 });

  const ok = await unsubscribePartner(createAdminClient(), partnerId);
  return ok
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Unsubscribe failed" }, { status: 500 });
}
