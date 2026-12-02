// src/lib/document-packages.ts
//
// Server-only read of the loan-type document lists in force: the built-in
// lists (@/data/program-document-packages) with staff edits laid over them.
//
// The table is RLS-locked with zero policies, so the read goes through the
// service role. Nothing here is sensitive — it is a list of document types per
// loan type — but callers that expose it still check the viewer is staff.

import { createAdminClient } from "@/lib/supabase/admin";
import { PROGRAM_DOCUMENT_PACKAGES } from "@/data/program-document-packages";
import {
  isRetiredDoc,
  mergePackageOverrides,
  type DocumentPackageMap,
  type PackageOverrideRow,
} from "@/lib/document-packages-shared";

type Db = ReturnType<typeof createAdminClient>;

/**
 * Codes of retired document types. A failed read means none — the lists then
 * still hold them, which is how the app behaved before retiring existed.
 */
export async function readRetiredDocCodes(db: Db): Promise<Set<string>> {
  // "*" not "code, retired_at": the column may not exist yet (migration 20261202).
  const { data, error } = await db.from("required_documents").select("*");
  if (error || !data) {
    console.error("[document-packages] retired document read failed:", error);
    return new Set();
  }
  return new Set(
    (data as { code: string; retired_at?: string | null }[]).filter(isRetiredDoc).map((d) => d.code),
  );
}

export type DocumentPackagesResult = {
  /** Keyed by loan type. Always usable — falls back to the built-in lists. */
  packages: DocumentPackageMap;
  /** The saved edits, for the editor to show who changed what. */
  overrides: PackageOverrideRow[];
  /** The edits couldn't be read; `packages` is the built-in lists only. */
  degraded: boolean;
};

export async function loadDocumentPackages(): Promise<DocumentPackagesResult> {
  try {
    const db = createAdminClient();
    const [{ data, error }, retired] = await Promise.all([
      db
        .from("loan_type_document_packages")
        .select("loan_type, document_codes, statement_months, updated_by, updated_at"),
      readRetiredDocCodes(db),
    ]);

    if (error || !data) {
      console.error("[document-packages] read failed, using the built-in lists:", error);
      return { packages: mergePackageOverrides([], retired), overrides: [], degraded: true };
    }

    const overrides = data as PackageOverrideRow[];
    return { packages: mergePackageOverrides(overrides, retired), overrides, degraded: false };
  } catch (err) {
    console.error("[document-packages] read threw, using the built-in lists:", err);
    return { packages: { ...PROGRAM_DOCUMENT_PACKAGES }, overrides: [], degraded: true };
  }
}
