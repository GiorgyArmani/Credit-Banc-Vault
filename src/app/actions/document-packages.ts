// src/app/actions/document-packages.ts
"use server";

// Everything the Loan Types page writes: a loan type's document list, a new
// loan type, a new document type. Admin and underwriting only; the tables are
// written with the service role, so the role check here is the gate.

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FALLBACK_DOCUMENT_PACKAGE, PROGRAM_DOCUMENT_PACKAGES } from "@/data/program-document-packages";
import {
  BANK_STATEMENTS_DOC_CODE,
  CLIENT_SCOPED_DOC_CODES,
  DEFAULT_BANK_STATEMENT_MONTHS,
} from "@/lib/document-scope";
import { readRetiredDocCodes } from "@/lib/document-packages";
import {
  isRetiredDoc,
  LOAN_TYPE_NAME_MAX,
  loanTypesFor,
  mergePackageOverrides,
  validateLoanTypeName,
  validateNewDocumentType,
  validatePackageInput,
  type PackageInput,
  type PackageOverrideRow,
} from "@/lib/document-packages-shared";

type ActionResult = { success: boolean; error?: string };

const NOT_ALLOWED = "Only admins and underwriting can change these lists.";

async function requireEditor() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: me } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  return me?.role === "admin" || me?.role === "underwriting" ? user : null;
}

function revalidate() {
  revalidatePath("/underwriting/loan-types");
  revalidatePath("/admin/uw/loan-types");
}

type Db = ReturnType<typeof createAdminClient>;

type CatalogRow = { id: string; code: string; label: string; retired_at?: string | null };

/** The whole document catalog, retired types included, or null when it can't be read. */
async function readCatalog(db: Db): Promise<CatalogRow[] | null> {
  // "*" so this works before retired_at exists (migration 20261202).
  const { data, error } = await db.from("required_documents").select("*");
  if (error || !data) {
    console.error("document-packages: catalog read failed:", error);
    return null;
  }
  return data as CatalogRow[];
}

/**
 * Document types the app itself depends on: the ones tied to the person, not
 * the business (DL, MyScoreIQ, PFS), bank statements (month counts, analysis),
 * and the baseline every new loan type and "Other" file starts with.
 */
function isProtectedDocCode(code: string): boolean {
  return (
    (CLIENT_SCOPED_DOC_CODES as readonly string[]).includes(code) ||
    code === BANK_STATEMENTS_DOC_CODE ||
    FALLBACK_DOCUMENT_PACKAGE.codes.includes(code)
  );
}

/** Every loan type that exists right now (built-in + added), or null on a failed read. */
async function readLoanTypes(db: Db): Promise<string[] | null> {
  const { data, error } = await db
    .from("loan_type_document_packages")
    .select("loan_type, document_codes, statement_months");
  if (error || !data) {
    console.error("document-packages: loan type read failed:", error);
    return null;
  }
  return loanTypesFor(mergePackageOverrides(data as PackageOverrideRow[]));
}

export async function saveDocumentPackage(input: PackageInput): Promise<ActionResult> {
  const user = await requireEditor();
  if (!user) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const [catalog, loan_types] = await Promise.all([readCatalog(db), readLoanTypes(db)]);
  if (!catalog) return { success: false, error: "Couldn't check the document catalog — try again." };
  if (!loan_types) return { success: false, error: "Couldn't load the loan types — try again." };

  const active_codes = new Set(catalog.filter((d) => !isRetiredDoc(d)).map((d) => d.code));
  const checked = validatePackageInput(input, active_codes, loan_types);
  if (!checked.ok) return { success: false, error: checked.error };

  const { error } = await db.from("loan_type_document_packages").upsert(
    { ...checked.value, updated_by: user.id, updated_at: new Date().toISOString() },
    { onConflict: "loan_type" },
  );
  if (error) {
    console.error("saveDocumentPackage: upsert failed:", error);
    return { success: false, error: `Couldn't save the list: ${error.message}` };
  }

  revalidate();
  return { success: true };
}

/**
 * Drop a loan type's saved row. For a built-in loan type that restores its
 * original list; for one staff added, the row IS the loan type, so this
 * deletes it from the pickers. Files already created keep what they have.
 */
export async function removeDocumentPackage(loan_type: string): Promise<ActionResult> {
  if (!(await requireEditor())) return { success: false, error: NOT_ALLOWED };
  if (typeof loan_type !== "string" || !loan_type || loan_type.length > LOAN_TYPE_NAME_MAX) {
    return { success: false, error: "That loan type isn't in the list." };
  }

  const { error } = await createAdminClient()
    .from("loan_type_document_packages")
    .delete()
    .eq("loan_type", loan_type);
  if (error) {
    console.error("removeDocumentPackage: delete failed:", error);
    return { success: false, error: `Couldn't remove it: ${error.message}` };
  }

  revalidate();
  return { success: true };
}

/**
 * Add a loan type. It opens with the baseline documents every file starts
 * with, which the editor then changes like any other list.
 */
export async function createLoanType(
  raw_name: string,
): Promise<ActionResult & { loan_type?: string }> {
  const user = await requireEditor();
  if (!user) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const [catalog, loan_types] = await Promise.all([readCatalog(db), readLoanTypes(db)]);
  if (!catalog) return { success: false, error: "Couldn't check the document catalog — try again." };
  if (!loan_types) return { success: false, error: "Couldn't load the loan types — try again." };

  const name = validateLoanTypeName(raw_name, loan_types);
  if (!name.ok) return { success: false, error: name.error };

  const in_catalog = new Set(catalog.map((d) => d.code));
  const document_codes = FALLBACK_DOCUMENT_PACKAGE.codes.filter((c) => in_catalog.has(c));
  if (document_codes.length === 0) {
    return { success: false, error: "The starting documents are missing from the catalog — nothing to open the list with." };
  }

  // insert, not upsert: two people adding the same name must not overwrite each other.
  const { error } = await db.from("loan_type_document_packages").insert({
    loan_type: name.value,
    document_codes,
    statement_months: document_codes.includes(BANK_STATEMENTS_DOC_CODE)
      ? (FALLBACK_DOCUMENT_PACKAGE.statementMonths ?? DEFAULT_BANK_STATEMENT_MONTHS)
      : null,
    updated_by: user.id,
  });
  if (error) {
    console.error("createLoanType: insert failed:", error);
    return {
      success: false,
      error: error.code === "23505" ? `"${name.value}" is already a loan type.` : `Couldn't add the loan type: ${error.message}`,
    };
  }

  revalidate();
  return { success: true, loan_type: name.value };
}

/**
 * Add a document type to the catalog. It becomes requestable everywhere a
 * document can be requested, not only on this page.
 */
export async function createDocumentType(input: {
  label: string;
  description?: string;
  allow_multiple?: boolean;
}): Promise<ActionResult & { document?: { code: string; label: string } }> {
  if (!(await requireEditor())) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const catalog = await readCatalog(db);
  if (!catalog) return { success: false, error: "Couldn't check the document catalog — try again." };

  const checked = validateNewDocumentType(input, catalog);
  if (!checked.ok) {
    // Same name as a retired type: point at Restore, not at a list it isn't in.
    const label = typeof input.label === "string" ? input.label.replace(/\s+/g, " ").trim().toLowerCase() : "";
    const retired = catalog.find((d) => isRetiredDoc(d) && d.label.trim().toLowerCase() === label);
    if (retired) {
      return { success: false, error: `"${retired.label}" was removed earlier — restore it under Removed document types.` };
    }
    return { success: false, error: checked.error };
  }

  const { error } = await db.from("required_documents").insert({ ...checked.value, is_core: false });
  if (error) {
    console.error("createDocumentType: insert failed:", error);
    return {
      success: false,
      error:
        error.code === "23505"
          ? "A document with that name already exists — refresh the page and add that one."
          : `Couldn't add the document: ${error.message}`,
    };
  }

  revalidate();
  return { success: true, document: { code: checked.value.code, label: checked.value.label } };
}

// ── Removing document types ─────────────────────────────────────────────────
//
// Remove deletes a type outright only when nothing has ever used it. A type
// that a client was asked for, or that has uploads, or that a built-in list
// names, can't be deleted (client_dynamic_documents points at it, and existing
// checklists need its label) — it is RETIRED instead: hidden from every picker
// and loan-type list, kept for the files that have it, and restorable.

const MIGRATION_MISSING =
  "The database update for removing document types hasn't been applied yet (migration 20261202_required_documents_retired_at.sql).";

function isMissingColumn(error: { code?: string; message?: string }): boolean {
  return error.code === "42703" || error.code === "PGRST204" || /retired_at/.test(error.message ?? "");
}

async function findDocType(
  db: Db,
  code: string,
): Promise<{ ok: true; doc: CatalogRow } | { ok: false; error: string }> {
  if (typeof code !== "string" || !code) return { ok: false, error: "That document type isn't in the catalog." };
  const { data, error } = await db.from("required_documents").select("*").eq("code", code).maybeSingle();
  if (error) {
    console.error("document-packages: document lookup failed:", error);
    return { ok: false, error: `Couldn't load the document type: ${error.message}` };
  }
  if (!data) return { ok: false, error: "That document type isn't in the catalog any more — refresh the page." };
  if (isProtectedDocCode(code)) {
    return { ok: false, error: `${(data as CatalogRow).label} is used by the app itself, so it can't be removed.` };
  }
  return { ok: true, doc: data as CatalogRow };
}

/**
 * Loan types whose list would be left empty without `code`, or null when the
 * lists can't be read. A loan type must never end up requesting nothing.
 */
async function listsLeftEmptyWithout(db: Db, code: string): Promise<string[] | null> {
  const [{ data, error }, retired] = await Promise.all([
    db.from("loan_type_document_packages").select("loan_type, document_codes, statement_months"),
    readRetiredDocCodes(db),
  ]);
  if (error || !data) {
    console.error("document-packages: loan type read failed:", error);
    return null;
  }
  const rows = data as PackageOverrideRow[];
  const before = mergePackageOverrides(rows, retired);
  const after = mergePackageOverrides(rows, new Set([...retired, code]));
  return Object.keys(after).filter((t) => after[t].codes.length === 0 && (before[t]?.codes.length ?? 0) > 0);
}

function emptyListError(label: string, loan_types: string[]): string {
  return `${label} is the only document on ${loan_types.join(", ")}. Add another document there first.`;
}

export async function removeDocumentType(
  code: string,
): Promise<ActionResult & { deleted?: boolean; retire_reason?: string }> {
  if (!(await requireEditor())) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const found = await findDocType(db, code);
  if (!found.ok) return { success: false, error: found.error };
  const { doc } = found;

  const [requests, uploads] = await Promise.all([
    db.from("client_dynamic_documents").select("id", { count: "exact", head: true }).eq("document_id", doc.id),
    db.from("user_documents").select("id", { count: "exact", head: true }).eq("doc_code", doc.code),
  ]);
  if (requests.error || uploads.error) {
    console.error("removeDocumentType: usage check failed:", requests.error ?? uploads.error);
    return { success: false, error: "Couldn't check whether any file uses it — try again." };
  }

  const built_in = Object.keys(PROGRAM_DOCUMENT_PACKAGES).filter((t) =>
    PROGRAM_DOCUMENT_PACKAGES[t].codes.includes(doc.code),
  );
  const files = requests.count ?? 0;
  const uploaded = uploads.count ?? 0;
  if (files > 0 || uploaded > 0 || built_in.length > 0) {
    const reason =
      files > 0 || uploaded > 0
        ? `It has been requested on ${files} file${files === 1 ? "" : "s"}${uploaded > 0 ? ` and has ${uploaded} upload${uploaded === 1 ? "" : "s"}` : ""}, so it can't be deleted.`
        : `It's on the original ${built_in.join(", ")} list, so it can't be deleted.`;
    return { success: false, retire_reason: reason };
  }

  // Take it off any saved list first, or those lists would point at nothing.
  const { data: rows, error: rows_error } = await db
    .from("loan_type_document_packages")
    .select("loan_type, document_codes")
    .contains("document_codes", [doc.code]);
  if (rows_error) {
    console.error("removeDocumentType: list read failed:", rows_error);
    return { success: false, error: "Couldn't load the loan type lists — try again." };
  }
  const emptied = (rows ?? [])
    .filter((r) => (r.document_codes as string[]).every((c) => c === doc.code))
    .map((r) => r.loan_type as string);
  if (emptied.length > 0) return { success: false, error: emptyListError(doc.label, emptied) };

  for (const row of rows ?? []) {
    const { error } = await db
      .from("loan_type_document_packages")
      .update({ document_codes: (row.document_codes as string[]).filter((c) => c !== doc.code) })
      .eq("loan_type", row.loan_type);
    if (error) {
      console.error("removeDocumentType: list update failed:", error);
      return { success: false, error: `Couldn't take it off the ${row.loan_type} list: ${error.message}` };
    }
  }

  const { error } = await db.from("required_documents").delete().eq("id", doc.id);
  if (error) {
    console.error("removeDocumentType: delete failed:", error);
    // A file was asked for it between the check and the delete.
    if (error.code === "23503") {
      return { success: false, retire_reason: "A file was just asked for it, so it can't be deleted." };
    }
    return { success: false, error: `Couldn't delete it: ${error.message}` };
  }

  revalidate();
  return { success: true, deleted: true };
}

export async function retireDocumentType(code: string): Promise<ActionResult> {
  if (!(await requireEditor())) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const found = await findDocType(db, code);
  if (!found.ok) return { success: false, error: found.error };
  const { doc } = found;
  if (isRetiredDoc(doc)) {
    revalidate();
    return { success: true };
  }

  const emptied = await listsLeftEmptyWithout(db, doc.code);
  if (!emptied) return { success: false, error: "Couldn't load the loan type lists — try again." };
  if (emptied.length > 0) return { success: false, error: emptyListError(doc.label, emptied) };

  const { error } = await db
    .from("required_documents")
    .update({ retired_at: new Date().toISOString() })
    .eq("id", doc.id);
  if (error) {
    console.error("retireDocumentType: update failed:", error);
    return { success: false, error: isMissingColumn(error) ? MIGRATION_MISSING : `Couldn't remove it: ${error.message}` };
  }

  revalidate();
  return { success: true };
}

/** Bring a retired type back. It returns to every list that still names it. */
export async function restoreDocumentType(code: string): Promise<ActionResult> {
  if (!(await requireEditor())) return { success: false, error: NOT_ALLOWED };

  const db = createAdminClient();
  const found = await findDocType(db, code);
  if (!found.ok) return { success: false, error: found.error };

  const { error } = await db.from("required_documents").update({ retired_at: null }).eq("id", found.doc.id);
  if (error) {
    console.error("restoreDocumentType: update failed:", error);
    return { success: false, error: isMissingColumn(error) ? MIGRATION_MISSING : `Couldn't restore it: ${error.message}` };
  }

  revalidate();
  return { success: true };
}
