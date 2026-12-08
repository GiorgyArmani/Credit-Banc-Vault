// src/lib/lender-api/signed-application-ssn.ts
//
// A file with no SSN on it usually has one anyway: the client typed it on the
// funding application they signed in SignWell. That is the client's own data,
// so it is copied onto the file instead of asking underwriting to retype it.

import { signWell } from "@/lib/signwell";
import type { AdminClient } from "./source";

/** The owner SSN box on both application templates (general + Personal Term Loan). */
const SSN_FIELD_API_ID = "application_client_ssn";

/** `123-45-6789` from a SignWell document's owner SSN box; null unless it holds exactly 9 digits. */
export function ssnFromSignedApplication(doc: unknown): string | null {
  const fields = ((doc as { fields?: unknown[] } | null)?.fields ?? []).flat(2) as Array<{
    api_id?: string;
    value?: unknown;
  } | null>;
  const d = String(fields.find((f) => f?.api_id === SSN_FIELD_API_ID)?.value ?? "").replace(/\D/g, "");
  return d.length === 9 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : null;
}

/**
 * Copies the SSN from the client's signed application onto their file, when the
 * file has none. Returns true when one was saved. Never throws: a file SignWell
 * can't answer for simply keeps asking underwriting, as before.
 *
 * Only a COMPLETED document sent to this client's email is believed — an
 * unsigned draft can hold anything.
 */
export async function recoverSsnFromSignedApplication(
  admin: AdminClient,
  vault: { id: string; user_id: string; client_email: string | null }
): Promise<boolean> {
  try {
    const email = (vault.client_email ?? "").trim().toLowerCase();
    if (!email) return false;

    const [{ data: docs }, { data: row }] = await Promise.all([
      admin
        .from("user_documents")
        .select("metadata")
        .eq("user_id", vault.user_id)
        .eq("doc_code", "funding_application")
        .order("upload_date", { ascending: false })
        .limit(10),
      admin.from("client_data_vault").select("contract_url").eq("id", vault.id).maybeSingle(),
    ]);

    const ids = new Set<string>();
    for (const d of docs ?? []) {
      const id = (d.metadata as { document_id?: unknown } | null)?.document_id;
      if (typeof id === "string" && id) ids.add(id);
    }
    // generate-contract appends ?doc_id=<SignWell id> to the signing URL.
    const fromUrl = /[?&]doc_id=([^&]+)/.exec(row?.contract_url ?? "")?.[1];
    if (fromUrl) ids.add(fromUrl);

    for (const id of [...ids].slice(0, 3)) {
      let doc: { status?: string; recipients?: Array<{ email?: string }> } | null;
      try {
        doc = await signWell.getDocument(id);
      } catch {
        continue;
      }
      if (String(doc?.status ?? "").toLowerCase() !== "completed") continue;
      const sentToClient = (doc?.recipients ?? []).some(
        (r) => (r.email ?? "").trim().toLowerCase() === email
      );
      if (!sentToClient) continue;

      const ssn = ssnFromSignedApplication(doc);
      if (!ssn) continue;

      // Only ever fills a blank — an SSN someone saved meanwhile wins.
      const { data: saved, error } = await admin
        .from("client_data_vault")
        .update({ ssn, updated_at: new Date().toISOString() })
        .eq("id", vault.id)
        .or("ssn.is.null,ssn.eq.")
        .select("id");
      if (error) {
        console.error("signed-application SSN save error:", error.message);
        return false;
      }
      return (saved ?? []).length > 0;
    }
    return false;
  } catch (err) {
    console.error("signed-application SSN lookup error:", err instanceof Error ? err.message : "unknown");
    return false;
  }
}
