// src/lib/partner-nudges/unsubscribe.ts
//
// Opt-out for the referral-partner nudges. Same stateless token as the
// post-funding one (`<id>.<hmac>`) but signed under its own scope, so a partner
// token can never unsubscribe a client and vice versa. Opting out stamps
// referral_partners.nudges_unsubscribed_at — it stops these emails only.

import { createHmac } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { secretsMatch } from "@/lib/secret-compare";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sign(partnerId: string): string {
  const secret = process.env.EMAIL_UNSUBSCRIBE_SECRET || process.env.CRON_SECRET;
  if (!secret) throw new Error("EMAIL_UNSUBSCRIBE_SECRET / CRON_SECRET is not set — cannot sign unsubscribe links");
  return createHmac("sha256", secret)
    .update(`partner-nudge-unsubscribe:${partnerId.toLowerCase()}`)
    .digest("base64url")
    .slice(0, 32);
}

export function makePartnerUnsubscribeToken(partnerId: string): string {
  return `${partnerId}.${sign(partnerId)}`;
}

/** The partner id the token was minted for, or null if it doesn't verify. */
export function verifyPartnerUnsubscribeToken(token: string | null | undefined): string | null {
  const [id, sig] = String(token ?? "").split(".");
  if (!id || !sig || !UUID_RE.test(id)) return null;
  try {
    return secretsMatch(sig, sign(id)) ? id : null;
  } catch {
    return null;
  }
}

export function partnerUnsubscribeUrls(partnerId: string, appUrl: string) {
  const token = makePartnerUnsubscribeToken(partnerId);
  return {
    page: `${appUrl}/unsubscribe/partner/${token}`,
    oneClick: `${appUrl}/api/unsubscribe/partner/${token}`,
  };
}

/** Stamp the opt-out. Idempotent — an earlier stamp is kept. */
export async function unsubscribePartner(db: SupabaseClient, partnerId: string): Promise<boolean> {
  const { error } = await db
    .from("referral_partners")
    .update({ nudges_unsubscribed_at: new Date().toISOString() })
    .eq("id", partnerId)
    .is("nudges_unsubscribed_at", null);
  if (error) {
    console.error("[partner-nudges] unsubscribe failed:", error);
    return false;
  }
  return true;
}
