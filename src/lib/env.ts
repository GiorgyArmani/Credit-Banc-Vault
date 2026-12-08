// Which deployment this is. The ISO sandbox is a second deployment of this same
// codebase against its own Supabase project, with APP_ENV=sandbox. In it, nothing
// may reach the outside world (see src/lib/sandbox/outbound-guard.ts).
// Unset or anything else = production behaviour.
export function isSandbox(): boolean {
  return process.env.APP_ENV === "sandbox";
}
