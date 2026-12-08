// src/lib/ptl-flow.ts
//
// What a file's loan type becoming Personal Term Loan sets off: the PTL
// application and the PTL document package. Two entry points — the loan type
// edited on an open round (Edit Profile), and a new funding round opened as
// PTL. Adding a PTL file (AddBusinessModal → businesses route) does the same on
// creation.

import type { SupabaseClient } from "@supabase/supabase-js";
import { packageForLoanTypes } from "@/data/program-document-packages";
import { loadDocumentPackages } from "@/lib/document-packages";
import { isRetiredDoc } from "@/lib/document-packages-shared";
import { isClientScopedDoc } from "@/lib/document-scope";
import { generateSignwellEnvelopeForBusiness } from "@/lib/business-contract";

/** Must match the FUNDING_OPTIONS / PROGRAM_DOCUMENT_PACKAGES key exactly. */
export const PTL_LOAN_TYPE = "Personal Term Loan";

/**
 * What a loan-type edit means for the PTL flow.
 *
 *   "start" — PTL is now the file's ONLY product and wasn't before. The PTL
 *             SignWell template is picked on an exact match, so a PTL file is
 *             always single-product.
 *   "mixed" — PTL was newly ticked next to other products. No PTL application
 *             exists for that; the editor is told instead of nothing happening.
 *   null    — nothing to do (PTL untouched, removed, or already PTL-only).
 */
export function ptlSwitch(
  previous: string | null | undefined,
  next: string | null | undefined,
): "start" | "mixed" | null {
  const list = (v: string | null | undefined) =>
    (v ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const before = list(previous);
  const after = list(next);
  const only = (types: string[]) => types.length === 1 && types[0] === PTL_LOAN_TYPE;

  if (only(after)) return only(before) ? null : "start";
  return after.includes(PTL_LOAN_TYPE) && !before.includes(PTL_LOAN_TYPE) ? "mixed" : null;
}

export const PTL_MIXED_NOTE =
  "Personal Term Loan was added next to other loan types — the PTL application and documents only go out when it is the file's only loan type.";

/**
 * required_documents ids of the PTL package that this file is not already
 * being asked for. Documents carry over: a slot that is already open is never
 * re-requested, since a re-request clears its approval.
 *
 * Client-scoped documents (driver's licence, PFS) live on the primary business,
 * the same rule requestDocuments applies when it files them.
 */
async function ptlDocumentsToRequest(
  admin: SupabaseClient,
  args: { clientVaultId: string; userId: string; businessProfileId: string },
): Promise<string[]> {
  const { packages } = await loadDocumentPackages();
  const { codes } = packageForLoanTypes([PTL_LOAN_TYPE], packages);
  if (codes.length === 0) return [];

  const [{ data: defs, error: defsErr }, { data: primary }] = await Promise.all([
    // "*" so retired_at is read when it exists (migration 20261202).
    admin.from("required_documents").select("*").in("code", codes),
    admin
      .from("business_profiles")
      .select("id")
      .eq("client_vault_id", args.clientVaultId)
      .eq("is_primary", true)
      .maybeSingle(),
  ]);
  if (defsErr) throw new Error(defsErr.message);
  const live = ((defs ?? []) as { id: string; code: string; retired_at?: string | null }[]).filter(
    (d) => !isRetiredDoc(d),
  );
  if (live.length === 0) return [];

  const { data: open, error: openErr } = await admin
    .from("client_dynamic_documents")
    .select("document_id, business_profile_id")
    .eq("user_id", args.userId)
    .eq("is_active", true)
    .in("document_id", live.map((d) => d.id));
  if (openErr) throw new Error(openErr.message);

  return live
    .filter((d) => {
      const biz = isClientScopedDoc(d.code) ? (primary?.id ?? null) : args.businessProfileId;
      return !(open ?? []).some((o) => o.document_id === d.id && o.business_profile_id === biz);
    })
    .map((d) => d.id);
}

/**
 * Run the PTL flow for a round whose loan type just became PTL (ptlSwitch
 * "start"): send the PTL application and request the PTL document package.
 * Call it once the save it belongs to can no longer fail.
 *
 * Never throws, and returns the line staff are shown: neither a contract going
 * out to the client nor a failed send is silent.
 */
export async function startPtlFlow(
  admin: SupabaseClient,
  a: {
    clientId: string;
    userId: string;
    businessProfileId: string;
    dealId: string | null;
    /** Primary file whose onboarding application is still unsigned. */
    awaitsOnboarding?: boolean;
    speedFlow?: boolean;
  },
): Promise<string> {
  const notes: string[] = [];

  try {
    if (a.awaitsOnboarding && a.speedFlow) {
      // generate-contract always gives speed-form clients the standard application.
      notes.push("speed-form clients sign the standard application at onboarding, so no PTL application was sent");
    } else if (a.awaitsOnboarding) {
      // generate-contract hands back an existing contract_url as-is; clearing
      // it makes onboarding issue the PTL template instead.
      const { error } = await admin.from("client_data_vault").update({ contract_url: null }).eq("id", a.clientId);
      if (error) throw new Error(error.message);
      notes.push("the client will sign the PTL application at onboarding");
    } else if (
      a.dealId &&
      (await generateSignwellEnvelopeForBusiness({
        admin,
        clientVaultId: a.clientId,
        businessId: a.businessProfileId,
        fundingDealId: a.dealId,
      }))
    ) {
      notes.push("the PTL application is waiting for the client to sign at their next login");
    } else {
      notes.push("the PTL application could NOT be sent (check the client's email and the SignWell PTL template)");
    }
  } catch (err) {
    notes.push(`the PTL application could NOT be sent: ${err instanceof Error ? err.message : err}`);
  }

  try {
    const ids = await ptlDocumentsToRequest(admin, {
      clientVaultId: a.clientId,
      userId: a.userId,
      businessProfileId: a.businessProfileId,
    });
    if (ids.length === 0) {
      notes.push("the PTL documents were already requested");
    } else {
      // The one request path (GHL tags, pipeline, UW alert on a locked file).
      // Imported here because that actions file imports this module.
      const { requestDocuments } = await import("@/app/advisor/dashboard/clients/[id]/actions");
      const res = await requestDocuments(a.clientId, ids, a.businessProfileId);
      notes.push(
        res.success
          ? `${ids.length} PTL document${ids.length === 1 ? "" : "s"} requested`
          : `the PTL documents could NOT be requested: ${res.error}`,
      );
    }
  } catch (err) {
    notes.push(`the PTL documents could NOT be requested: ${err instanceof Error ? err.message : err}`);
  }

  return `Personal Term Loan: ${notes.join("; ")}.`;
}
