// src/lib/lender-api/documents.ts
//
// Which vault files can go to a lender, and turning the chosen ones into
// signed URLs the lender fetches. Reuses the share-link watermark pipeline:
// stampable files (PDF/JPEG/PNG, and spreadsheets — converted to PDF) go out as
// the cached stamped copy; anything else goes out as the original — only
// because UW explicitly ticked it. A PDF over the provider's maxFileBytes goes
// out as parts.

import { matchesActiveBusiness } from "@/lib/document-scope";
import { isLenderDocumentAllowedFor } from "@/lib/document-groups";
import { filterToExistingObjects, groupScopedCategoryLabel, loadGroupsByBusiness } from "@/lib/share-links";
import { DOCUMENTS_BUCKET, getWatermarkedPath, isStampable } from "@/lib/watermark";
import { isSpreadsheet } from "@/lib/spreadsheet-to-pdf";
import type {
  LenderApiProvider,
  LenderApiSource,
  OutboundDocument,
  OutboundDocumentResult,
  SubmittableDocument,
} from "./types";
import type { AdminClient } from "./source";
import { partFilename, splitPdf } from "./file-prep";

/** Lenders process attachments asynchronously; give them a day to fetch. */
export const SIGNED_URL_TTL_FOR_LENDER = 86_400;

export interface DocumentRow {
  id: string;
  name: string;
  custom_label: string | null;
  doc_code: string | null;
  category: string | null;
  business_profile_id: string | null;
  funding_deal_id: string | null;
  status: string | null;
  document_group_id: string | null;
  storage_path: string;
  type: string | null;
}

export interface ApprovalRow {
  doc_code: string;
  business_profile_id: string | null;
  funding_deal_id: string | null;
}

/** Our own lender-facing funding application (agreement page removed), uploaded by UW. */
export const LENDER_APPLICATION_DOC_CODE = "funding_application_lenders";
const LENDER_APPLICATION_LABEL = "Funding Application (lender version)";
/** The client-signed application. Stands down when a lender version is on file. */
const CLIENT_APPLICATION_DOC_CODES: readonly string[] = ["funding_application", "signed_application"];

/**
 * The code a provider sees. Every provider maps "funding_application" to its
 * application type, so the lender version goes out as the application everywhere
 * without each lender module having to know the code.
 */
export function providerDocCode(code: string | null): string | null {
  return code === LENDER_APPLICATION_DOC_CODE ? "funding_application" : code;
}

const DOCUMENT_COLUMNS =
  "id, name, custom_label, doc_code, category, business_profile_id, funding_deal_id, status, document_group_id, storage_path, type";

export function selectSubmittable(args: {
  rows: DocumentRow[];
  /** The provider's acceptsSpreadsheets: true sends .xlsx as is, otherwise as a stamped PDF. */
  acceptsSpreadsheets?: boolean;
  approvals: ApprovalRow[];
  businessProfileId: string | null;
  labelFor: (code: string, groupId: string | null) => string;
  tagsForDocCode: (code: string | null) => string[];
  /** The lender this submission goes to. Gates Lender Documentation files. */
  lenderName?: string | null;
  /** The group name a file is filed under (null when ungrouped / unknown). */
  groupNameFor?: (groupId: string | null) => string | null;
}): SubmittableDocument[] {
  const { rows, approvals, businessProfileId } = args;
  const out: SubmittableDocument[] = [];

  const offered = rows.filter((row) => {
    const code = row.doc_code ?? row.category;
    if (!code) return false;
    if (row.status === "rejected") return false;
    if (!matchesActiveBusiness(row.business_profile_id, businessProfileId, code)) return false;
    // Another lender's branded app / COI never goes out, not even as an option.
    return isLenderDocumentAllowedFor(code, args.groupNameFor?.(row.document_group_id) ?? null, args.lenderName);
  });
  const hasLenderApplication = offered.some((r) => (r.doc_code ?? r.category) === LENDER_APPLICATION_DOC_CODE);

  for (const row of offered) {
    const code = (row.doc_code ?? row.category)!;
    const isLenderApplication = code === LENDER_APPLICATION_DOC_CODE;
    const isClientApplication = CLIENT_APPLICATION_DOC_CODES.includes(code);

    const approved = approvals.some(
      (a) =>
        a.doc_code === code &&
        matchesActiveBusiness(a.business_profile_id, businessProfileId, code)
    );

    out.push({
      id: row.id,
      file_name: row.custom_label || row.name || "Document",
      label: args.labelFor(code, row.document_group_id),
      doc_code: code,
      tags: args.tagsForDocCode(providerDocCode(code)),
      stampable: sendsStamped(row.type, row.name, args.acceptsSpreadsheets),
      // The lender version is the application we send: ticked by default (UW
      // uploaded it for exactly this), and the client-signed one stands down.
      // Both stay tickable, so UW still chooses which goes out.
      preselected: isLenderApplication || (approved && !(isClientApplication && hasLenderApplication)),
      application: isLenderApplication || isClientApplication,
    });
  }

  return out.sort((a, b) => a.label.localeCompare(b.label) || a.file_name.localeCompare(b.file_name));
}

const EXTENSION_RE = /\.[A-Za-z0-9]+$/;

export function outboundFilename(row: { custom_label: string | null; name: string }, stamped: boolean): string {
  const base = (row.custom_label || row.name || "document").replace(/[\\/]+/g, "-").replace(/\s+-\s*|\s*-\s+/g, " - ").trim();
  if (stamped) return `${base.replace(EXTENSION_RE, "")}.pdf`;
  // A custom label usually has no extension; the lender needs one to open the
  // original (unstamped) file, so borrow it from the stored file name.
  if (!EXTENSION_RE.test(base)) {
    const ext = (row.name ?? "").match(EXTENSION_RE)?.[0];
    if (ext) return `${base}${ext}`;
  }
  return base;
}

async function loadRows(admin: AdminClient, source: LenderApiSource) {
  const clientId = source.assignment.client_id;
  const businessId = source.assignment.business_profile_id;

  const [{ data: rows }, { data: approvals }, { data: required }, groups] = await Promise.all([
    admin.from("user_documents").select(DOCUMENT_COLUMNS).eq("user_id", source.vault.user_id),
    admin
      .from("document_category_approvals")
      .select("doc_code, business_profile_id, funding_deal_id")
      .eq("client_vault_id", clientId),
    admin.from("required_documents").select("code, label"),
    loadGroupsByBusiness(admin, clientId, businessId),
  ]);

  const labelByCode = new Map<string, string>((required ?? []).map((r: any) => [r.code, r.label]));
  const existing = await filterToExistingObjects(admin, source.vault.user_id, (rows ?? []) as DocumentRow[]);

  return {
    rows: existing,
    approvals: (approvals ?? []) as ApprovalRow[],
    labelFor: (code: string, groupId: string | null) =>
      groupScopedCategoryLabel(
        // The lender version has no required_documents row (it is never requested).
        labelByCode.get(code) || (code === LENDER_APPLICATION_DOC_CODE ? LENDER_APPLICATION_LABEL : code),
        groupId,
        groups
      ),
    groupNameFor: (groupId: string | null) => (groupId ? groups.get(groupId)?.name ?? null : null),
  };
}

export async function listSubmittableDocuments(
  admin: AdminClient,
  source: LenderApiSource,
  provider: LenderApiProvider
): Promise<SubmittableDocument[]> {
  const { rows, approvals, labelFor, groupNameFor } = await loadRows(admin, source);
  return selectSubmittable({
    rows,
    approvals,
    businessProfileId: source.assignment.business_profile_id,
    labelFor,
    tagsForDocCode: (c) => provider.tagsForDocCode(c),
    acceptsSpreadsheets: provider.acceptsSpreadsheets,
    lenderName: source.assignment.lender_name,
    groupNameFor,
  });
}

/**
 * A lender that can't take .xlsx gets a spreadsheet as a stamped PDF; one that
 * can gets the original. (Share links always keep the .xlsx — see getWatermarkedPath.)
 */
const sendsStamped = (type: string | null, name: string, acceptsSpreadsheets?: boolean) =>
  isStampable(type, name) || (!acceptsSpreadsheets && isSpreadsheet(type, name));

/** Where the parts of a split file are stored, next to the watermark cache. */
const LENDER_PARTS_PREFIX = "lender-parts";

/**
 * The storage paths to send for one file: the file itself, or — when it is a
 * PDF over the lender's per-file limit — the parts it splits into. Parts are
 * written under lender-parts/<limit>mb/… and reused by every later send.
 */
async function pathsWithinLimit(
  admin: AdminClient,
  path: string,
  maxBytes: number | undefined
): Promise<string[] | { error: string; terminal: boolean }> {
  if (!maxBytes || !/\.pdf$/i.test(path)) return [path];
  const bucket = admin.storage.from(DOCUMENTS_BUCKET);
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const { data: listed } = await bucket.list(path.slice(0, slash), { search: name, limit: 1 });
  const size = listed?.find((f) => f.name === name)?.metadata?.size;
  if (typeof size !== "number" || size <= maxBytes) return [path];

  const mb = Math.floor(maxBytes / (1024 * 1024));
  const dir = `${LENDER_PARTS_PREFIX}/${mb}mb/${path.replace(/\.pdf$/i, "")}`;
  const { data: cached } = await bucket.list(dir, { limit: 100 });
  const done = (cached ?? []).map((f) => f.name).filter((n) => /^part-\d+-of-\d+\.pdf$/.test(n));
  const count = done.length ? Number(/of-(\d+)/.exec(done[0])![1]) : 0;
  if (count && done.length === count) {
    return Array.from({ length: count }, (_, i) => `${dir}/part-${i + 1}-of-${count}.pdf`);
  }

  const { data: blob, error } = await bucket.download(path);
  if (error || !blob) return { error: "Could not prepare file", terminal: false };
  let parts: Uint8Array[];
  try {
    parts = await splitPdf(new Uint8Array(await blob.arrayBuffer()), maxBytes);
  } catch {
    return { error: `This lender takes files up to ${mb} MB and this one couldn't be split to fit — compress it and upload it again`, terminal: true };
  }
  const paths: string[] = [];
  for (const [i, bytes] of parts.entries()) {
    const target = `${dir}/part-${i + 1}-of-${parts.length}.pdf`;
    const { error: upload_error } = await bucket.upload(target, bytes, { contentType: "application/pdf", upsert: true });
    if (upload_error) return { error: "Could not prepare file", terminal: false };
    paths.push(target);
  }
  return paths;
}

export async function prepareOutboundDocuments(
  admin: AdminClient,
  source: LenderApiSource,
  provider: LenderApiProvider,
  documentIds: string[]
): Promise<{ docs: OutboundDocument[]; failures: OutboundDocumentResult[] }> {
  const { rows, approvals, labelFor, groupNameFor } = await loadRows(admin, source);
  // Authorization: only files the panel could have offered for this business
  // may leave. Anything else (a forged id, or a file deleted or
  // re-scoped since the send) is recorded as unavailable — terminal, so the
  // submission can still settle instead of retrying it forever.
  const allowed = new Set(
    selectSubmittable({
      rows,
      approvals,
      businessProfileId: source.assignment.business_profile_id,
        labelFor,
      tagsForDocCode: (c) => provider.tagsForDocCode(c),
      acceptsSpreadsheets: provider.acceptsSpreadsheets,
      lenderName: source.assignment.lender_name,
      groupNameFor,
    }).map((d) => d.id)
  );
  const rowById = new Map(rows.map((r) => [r.id, r]));

  const docs: OutboundDocument[] = [];
  const failures: OutboundDocumentResult[] = [];

  // Sequential on purpose: first-time stamping loads whole PDFs into memory.
  for (const id of documentIds) {
    const row = rowById.get(id);
    if (!row || !allowed.has(id)) {
      failures.push({
        documentId: id,
        filename: "(unavailable)",
        stamped: false,
        accepted: false,
        unavailable: true,
        error: "No longer available",
      });
      continue;
    }

    const serve = sendsStamped(row.type, row.name, provider.acceptsSpreadsheets)
      ? await getWatermarkedPath(admin, { storage_path: row.storage_path, type: row.type, name: row.name }, { convertSpreadsheets: true })
      : { path: row.storage_path, stamped: false, generated: false };

    const filename = outboundFilename(row, serve.stamped);
    const paths = await pathsWithinLimit(admin, serve.path, provider.maxFileBytes);
    if ("error" in paths) {
      failures.push({ documentId: id, filename, stamped: serve.stamped, accepted: false, unavailable: paths.terminal, error: paths.error });
      continue;
    }

    const urls: string[] = [];
    for (const path of paths) {
      const { data: signed, error } = await admin.storage
        .from(DOCUMENTS_BUCKET)
        .createSignedUrl(path, SIGNED_URL_TTL_FOR_LENDER);
      if (error || !signed?.signedUrl) {
        console.error(`lender-api: could not sign document ${id}: ${error?.message ?? "no url"}`);
        break;
      }
      urls.push(signed.signedUrl);
    }
    if (urls.length !== paths.length) {
      failures.push({ documentId: id, filename, stamped: serve.stamped, accepted: false, error: "Could not prepare file" });
      continue;
    }

    urls.forEach((url, i) =>
      docs.push({
        documentId: id,
        filename: urls.length > 1 ? partFilename(filename, i, urls.length) : filename,
        url,
        docCode: providerDocCode(row.doc_code ?? row.category),
        stamped: serve.stamped,
      })
    );
  }

  return { docs, failures };
}
