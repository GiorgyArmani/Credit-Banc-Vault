// Runs once per server instance, before any request (Next.js instrumentation).
// In the ISO sandbox deployment it locks outbound network to Supabase + our own
// origin; in production installOutboundGuard() returns without touching fetch.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installOutboundGuard } = await import("@/lib/sandbox/outbound-guard");
    installOutboundGuard();
  }
}
