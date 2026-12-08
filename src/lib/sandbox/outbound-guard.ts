// Sandbox outbound guard. In the ISO sandbox deployment, every fetch to anything
// other than our own Supabase project or our own origin is REFUSED (thrown, never
// faked — a fake 200 would be parsed as a real GHL/SignWell reply) and recorded in
// sandbox_outbox so the ISO portal can show "what we would have sent".
//
// One global wrap instead of a check per integration: GHL, Slack, SignWell,
// Telzio, Giftronaut and 13 lender providers all call fetch from many places,
// and a missed call site in the sandbox is a real email or a real lender
// submission. The non-fetch paths (nodemailer, mailgun.js, Stripe SDK) are
// guarded where they are created. Installed from src/instrumentation.ts.

import { isSandbox } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";

export type SandboxOutboundEvent = {
  channel: "http" | "email" | "stripe";
  target: string;
  payload?: unknown;
  vaultId?: string | null;
};

const GUARD_MARK = Symbol.for("cbv.sandboxOutboundGuard");

export function isAllowedOutbound(url: string, allowedOrigins: string[]): boolean {
  if (url.startsWith("/")) return true;
  try {
    return allowedOrigins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

function allowedOrigins(): string[] {
  return [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_APP_URL]
    .filter((v): v is string => !!v)
    .map((v) => new URL(v).origin);
}

export async function recordSandboxOutbound(e: SandboxOutboundEvent): Promise<void> {
  try {
    const { error } = await createAdminClient().from("sandbox_outbox").insert({
      channel: e.channel,
      target: e.target,
      payload: e.payload ?? null,
      vault_id: e.vaultId ?? null,
    });
    if (error) console.error("[sandbox] could not record outbound:", error.message);
  } catch (err) {
    console.error("[sandbox] could not record outbound:", err);
  }
}

export function installOutboundGuard(opts: { record?: (e: SandboxOutboundEvent) => Promise<void> } = {}): void {
  if (!isSandbox()) return;
  const original = globalThis.fetch;
  if ((original as unknown as Record<symbol, boolean>)[GUARD_MARK]) return;
  const record = opts.record ?? recordSandboxOutbound;

  const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (isAllowedOutbound(url, allowedOrigins())) return original(input, init);

    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    await record({
      channel: "http",
      target: `${method} ${url}`,
      payload: typeof init?.body === "string" ? init.body : null,
    }).catch(() => {});
    throw new Error(`Sandbox blocked outbound request to ${new URL(url).host}`);
  };
  (guarded as unknown as Record<symbol, boolean>)[GUARD_MARK] = true;
  globalThis.fetch = guarded as typeof fetch;
}
