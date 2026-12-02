// src/lib/partner-nudges/last-deal.ts
//
// When each referral partner last sent us a deal: the newest of their client
// files' creation dates and any later funding round on those files (a client
// coming back through the partner is a new deal too). Vault data only — deals
// from before the Vault launched aren't here.

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

/** referral_partner_id → ISO timestamp of their last deal. Partners with no deal are absent. */
export async function loadPartnerLastDeals(db: SupabaseClient): Promise<Map<string, string>> {
  const vaults = await fetchAllRows<{ id: string; referral_partner_id: string; created_at: string }>(() =>
    db
      .from("client_data_vault")
      .select("id, referral_partner_id, created_at")
      .not("referral_partner_id", "is", null)
      .order("id")
  );
  if (vaults.error) throw new Error(`load partner vaults: ${vaults.error.message}`);

  const rounds = await fetchAllRows<{ created_at: string; business_profiles: { client_vault_id: string | null } | null }>(
    () => db.from("funding_deals").select("created_at, business_profiles!inner(client_vault_id)").order("id")
  );
  if (rounds.error) throw new Error(`load funding rounds: ${rounds.error.message}`);

  const partnerOfVault = new Map(vaults.data.map((v) => [v.id, v.referral_partner_id]));
  const last = new Map<string, string>();
  const bump = (partnerId: string | undefined, at: string | null | undefined) => {
    if (!partnerId || !at) return;
    const cur = last.get(partnerId);
    if (!cur || Date.parse(at) > Date.parse(cur)) last.set(partnerId, at);
  };

  for (const v of vaults.data) bump(v.referral_partner_id, v.created_at);
  for (const r of rounds.data) {
    const vaultId = r.business_profiles?.client_vault_id;
    if (vaultId) bump(partnerOfVault.get(vaultId), r.created_at);
  }
  return last;
}
