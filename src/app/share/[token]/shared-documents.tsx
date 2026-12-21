"use client";

// Client list for the public lender share page: an outline of the packet —
// document type → the folders underwriting filed things into → files — with a
// search box, in-app preview and ZIP downloads at every level.
//
// WHY AN OUTLINE. The biggest file we share is 618 documents in 159 folders
// (one folder per entity, repeated under six document types). Rendered as flat
// sections that is a page nobody can scan. Collapsed, it is ~20 rows; and
// because the search matches folder names, typing an entity pulls its folder
// out of every document type at once.
//
// Bulk download matters more here than anywhere else in the product. One
// Download button per row means a lender clicking hundreds of times — which
// nobody does, so in practice they ask us to email a zip instead. The archive
// mirrors the outline on screen (`Tax Returns/2024/…`).

import { useDeferredValue, useMemo, useState } from "react";
import {
  ChevronRight,
  Download,
  Eye,
  Files,
  FileText,
  Folder,
  FolderArchive,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { FilePreviewModal } from "@/components/file-preview-modal";
import type { SharedDocument } from "@/lib/share-links";
import { downloadFilesAsZip, type ZipEntry } from "@/lib/zip-download";
import {
  buildShareTree,
  UNFILED_LABEL,
  type ShareSection,
  type ShareView,
} from "./share-tree";

/** A packet this small reads best fully open; a bigger one starts collapsed. */
const OPEN_ALL_UP_TO = 30;
const CARD = "rounded-2xl border border-black/5 bg-white shadow-[0_1px_2px_rgba(0,3,33,0.04)]";

function format_size(bytes: number | null): string {
  if (!bytes && bytes !== 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Extension carried over from the stored file name, so the zip entry opens. */
function with_extension(doc: SharedDocument): string {
  if (/\.[A-Za-z0-9]{1,5}$/.test(doc.display_name)) return doc.display_name;
  // Fall back to the MIME subtype when the display name has no extension —
  // an extensionless file inside a zip is one the lender has to guess at.
  const subtype = doc.type?.split("/")[1]?.split(";")[0];
  if (!subtype) return doc.display_name;
  const ext = subtype === "jpeg" ? "jpg" : subtype;
  return `${doc.display_name}.${ext}`;
}

// \u0000 can't appear in a label, so a subsection key never collides with a section key.
function sub_key(section: string, sub: string | null): string {
  return `${section}\u0000${sub ?? ""}`;
}

function all_keys(tree: ShareSection[]): string[] {
  return tree.flatMap((s) => [s.key, ...s.subsections.map((sub) => sub_key(s.key, sub.label))]);
}

interface ZipItem {
  doc: SharedDocument;
  /** Directories inside the archive, outermost first. */
  folder: string[];
}

/** A section's files, each inside a directory named after its subsection. */
function section_items(section: ShareSection): ZipItem[] {
  return section.subsections.flatMap((sub) =>
    sub.documents.map((doc) => ({ doc, folder: sub.label ? [sub.label] : [] }))
  );
}

function flipped(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

interface ZipState {
  /** The type or folder key being zipped, or "__all__" for the toolbar button. */
  scope: string;
  completed: number;
  total: number;
}

/** Added after this link was sent. The lender may have already reviewed the
 *  packet once; without this they would have to diff it by hand. */
function NewBadge({ count }: { count?: number }) {
  return (
    <span className="shrink-0 rounded-full bg-cb-mint/20 px-2 py-0.5 font-label text-[9px] font-bold uppercase tracking-[0.15em] text-on-primary-container">
      {count ? `${count} new` : "New"}
    </span>
  );
}

function ZipButton({
  scope,
  label,
  count,
  zipping,
  onClick,
}: {
  scope: string;
  label: string;
  count: number;
  zipping: ZipState | null;
  onClick: () => void;
}) {
  const busy = zipping?.scope === scope;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!!zipping}
      aria-label={`Download ${label} as a ZIP (${plural(count, "file")})`}
      className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 font-label text-[10px] font-bold uppercase tracking-[0.15em] text-on-primary-container transition-colors hover:bg-cb-mint/10 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {busy ? (
        <>
          <Loader2 className="h-3 w-3 animate-spin" />
          {zipping!.completed}/{zipping!.total}
        </>
      ) : (
        <>
          <FolderArchive className="h-3 w-3" />
          Zip {count}
        </>
      )}
    </button>
  );
}

export function SharedDocuments({
  documents,
  packageName,
}: {
  documents: SharedDocument[];
  /** Business name — becomes the archive's file name. */
  packageName: string;
}) {
  const [preview, set_preview] = useState<SharedDocument | null>(null);
  const [zipping, set_zipping] = useState<ZipState | null>(null);
  const [query, set_query] = useState("");
  const [view, set_view] = useState<ShareView>("type");
  const initial_open = (v: ShareView) =>
    new Set(documents.length > OPEN_ALL_UP_TO ? [] : all_keys(buildShareTree(documents, "", v)));
  const [open, set_open] = useState<Set<string>>(() => initial_open("type"));
  // Search results start fully open; this holds what the reader then closed.
  const [closed_in_search, set_closed_in_search] = useState<Set<string>>(new Set());

  // Deferred so typing stays instant while a 600-row result list re-renders.
  const deferred_query = useDeferredValue(query);
  const searching = deferred_query.trim().length > 0;
  const tree = useMemo(
    () => buildShareTree(documents, deferred_query, view),
    [documents, deferred_query, view]
  );
  const shown_count = tree.reduce((n, section) => n + section.count, 0);
  // Regrouping only means something when the team actually made folders.
  const has_any_folder = useMemo(() => documents.some((d) => d.folder_label !== null), [documents]);

  function change_view(next: ShareView) {
    set_view(next);
    set_open(initial_open(next));
    set_closed_in_search(new Set());
  }

  function change_query(value: string) {
    set_query(value);
    set_closed_in_search(new Set());
  }

  const is_open = (key: string) => (searching ? !closed_in_search.has(key) : open.has(key));
  const toggle = (key: string) =>
    searching ? set_closed_in_search((s) => flipped(s, key)) : set_open((s) => flipped(s, key));

  /**
   * The archive repeats the outline BELOW the thing being zipped as
   * directories, in whichever cut is on screen: the whole packet gets
   * `Section/Subsection/`, a section's zip gets `Subsection/`, and a single
   * subsection's zip is flat — nesting it inside a directory of its own name
   * would just add a click.
   */
  async function run_zip(scope: string, label: string, items: ZipItem[]) {
    if (zipping) return;

    const entries: ZipEntry[] = items.map(({ doc, folder }) => ({
      name: with_extension(doc),
      // The view URL redirects to the same signed object; the download variant
      // only adds a content-disposition hint the zip has no use for.
      url: doc.view_url,
      folder,
    }));

    set_zipping({ scope, completed: 0, total: entries.length });
    try {
      const result = await downloadFilesAsZip(entries, `${packageName} - ${label}`, (p) =>
        set_zipping({ scope, completed: p.completed, total: p.total })
      );
      // Silent on cancel: the lender closed the save dialog on purpose.
      if (result.saved && result.failed.length > 0) {
        console.warn("zip: files skipped", result.failed);
      }
    } catch (err) {
      console.error("zip failed:", err);
    } finally {
      set_zipping(null);
    }
  }

  function file_rows(docs: SharedDocument[], indent: string) {
    return (
      <ul className="divide-y divide-black/5">
        {docs.map((doc) => (
          <li
            key={doc.id}
            className={`flex items-center justify-between gap-3 py-3 pr-3 transition-colors hover:bg-cb-cream/50 ${indent}`}
          >
            <button
              type="button"
              onClick={() => set_preview(doc)}
              className="flex min-w-0 flex-1 items-center gap-3 text-left"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-cb-mint/10 text-on-primary-container">
                <FileText className="h-4 w-4" />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-2 text-sm font-semibold text-cb-ink">
                  <span className="line-clamp-3 break-words sm:line-clamp-2" title={doc.display_name}>
                    {doc.display_name}
                  </span>
                  {doc.is_new && <NewBadge />}
                </span>
                {doc.size != null && (
                  <span className="block text-[11px] text-cb-gray">{format_size(doc.size)}</span>
                )}
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => set_preview(doc)}
                className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-[11px] font-bold text-cb-ink/60 transition-colors hover:bg-black/[0.04]"
              >
                <Eye className="h-3.5 w-3.5" />
                View
              </button>
              <a
                href={doc.download_url}
                aria-label={`Download ${doc.display_name}`}
                className="flex items-center gap-1.5 rounded-lg bg-cb-navy px-3 py-2 text-[11px] font-bold text-primary-fixed transition-transform hover:scale-[1.03]"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Download</span>
              </a>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      {/* Search + packet download. Sticky: on a long packet the search box is
          how the reader gets anywhere, so it must not scroll away. */}
      {documents.length > 1 && (
        <div className="sticky top-0 z-10 -mx-1 bg-cb-cream px-1 pb-3 pt-3">
          <div className={`flex flex-wrap items-center gap-3 p-3 ${CARD}`}>
            <div className="relative min-w-[14rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cb-gray" />
              <input
                type="text"
                inputMode="search"
                value={query}
                onChange={(e) => change_query(e.target.value)}
                aria-label="Search documents"
                placeholder="Search by entity, document type or file name"
                className="w-full rounded-xl border border-black/10 bg-cb-cream/50 py-2.5 pl-9 pr-9 text-sm text-cb-ink placeholder:text-cb-gray focus:border-cb-mint focus:outline-none focus:ring-2 focus:ring-cb-mint/30"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => change_query("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-cb-gray hover:bg-black/[0.05] hover:text-cb-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {shown_count > 0 && (
              <button
                type="button"
                onClick={() =>
                  run_zip(
                    "__all__",
                    searching ? `Search - ${deferred_query.trim()}` : "All documents",
                    tree.flatMap((section) =>
                      section_items(section).map(({ doc, folder }) => ({
                        doc,
                        folder: [section.label, ...folder],
                      }))
                    )
                  )
                }
                disabled={!!zipping}
                className="flex shrink-0 items-center gap-2 rounded-xl bg-cb-navy px-4 py-2.5 text-[12px] font-bold text-primary-fixed transition-transform hover:scale-[1.03] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:scale-100"
              >
                {zipping?.scope === "__all__" ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {zipping.completed}/{zipping.total}
                  </>
                ) : (
                  <>
                    <FolderArchive className="h-4 w-4" />
                    {searching ? "Download results" : "Download all"} ({shown_count})
                  </>
                )}
              </button>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
            <p aria-live="polite" className="text-[11px] font-medium text-cb-gray">
              {searching
                ? `${shown_count} of ${plural(documents.length, "document")} match`
                : `${plural(documents.length, "document")} in ${plural(tree.length, view === "type" ? "document type" : "folder")}`}
            </p>
            {has_any_folder && (
              <div
                role="group"
                aria-label="Group documents by"
                className="flex shrink-0 items-center gap-0.5 rounded-lg bg-black/[0.05] p-0.5"
              >
                {(["type", "folder"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => change_view(v)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      view === v ? "bg-white text-cb-ink shadow-sm" : "text-cb-ink/60 hover:text-cb-ink"
                    }`}
                  >
                    {v === "type" ? "By document type" : "By folder"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {searching && tree.length === 0 && (
        <div className={`p-10 text-center ${CARD}`}>
          <p className="text-sm font-semibold text-cb-ink">
            No documents match “{deferred_query.trim()}”.
          </p>
          <button
            type="button"
            onClick={() => change_query("")}
            className="mt-3 rounded-lg px-3 py-2 text-[12px] font-bold text-on-primary-container hover:bg-cb-mint/10"
          >
            Clear search
          </button>
        </div>
      )}

      <div className="space-y-3">
        {tree.map((section) => {
          const section_open = is_open(section.key);
          // A document type nobody filed into folders is just its files.
          const nested = section.subsections.some((sub) => sub.label !== null);
          const named = section.subsections.filter((sub) => sub.label !== null).length;
          const SubIcon = view === "type" ? Folder : Files;
          return (
            <section key={section.key} className={`overflow-hidden ${CARD}`}>
              <div className="flex items-center gap-1 pr-3">
                <button
                  type="button"
                  onClick={() => toggle(section.key)}
                  aria-expanded={section_open}
                  className="flex min-w-0 flex-1 items-center gap-3 p-4 text-left transition-colors hover:bg-cb-cream/50"
                >
                  <ChevronRight
                    className={`h-4 w-4 shrink-0 text-cb-gray transition-transform ${section_open ? "rotate-90" : ""}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-headline text-[15px] font-extrabold tracking-tight text-cb-ink">
                      {section.label}
                    </span>
                    <span className="block text-[11px] text-cb-gray">
                      {plural(section.count, "file")}
                      {nested && ` · ${plural(named, view === "type" ? "folder" : "document type")}`}
                    </span>
                  </span>
                  {section.new_count > 0 && <NewBadge count={section.new_count} />}
                </button>
                {section.count > 1 && (
                  <ZipButton
                    scope={section.key}
                    label={section.label}
                    count={section.count}
                    zipping={zipping}
                    onClick={() => run_zip(section.key, section.label, section_items(section))}
                  />
                )}
              </div>

              {section_open && (
                <div className="border-t border-black/5">
                  {!nested
                    ? file_rows(section.subsections[0].documents, "pl-4 sm:pl-11")
                    : section.subsections.map((sub) => {
                        const key = sub_key(section.key, sub.label);
                        const label = sub.label ?? UNFILED_LABEL;
                        const zip_label = `${section.label} - ${label}`;
                        const sub_open = is_open(key);
                        const new_count = sub.documents.filter((d) => d.is_new).length;
                        return (
                          <div key={key} className="border-b border-black/5 last:border-b-0">
                            <div className="flex items-center gap-1 pr-3">
                              <button
                                type="button"
                                onClick={() => toggle(key)}
                                aria-expanded={sub_open}
                                className="flex min-w-0 flex-1 items-center gap-2.5 py-2.5 pl-6 pr-2 text-left transition-colors hover:bg-cb-cream/50 sm:pl-11"
                              >
                                <ChevronRight
                                  className={`h-3.5 w-3.5 shrink-0 text-cb-gray transition-transform ${sub_open ? "rotate-90" : ""}`}
                                />
                                <SubIcon className="h-4 w-4 shrink-0 text-cb-mint" />
                                <span className="min-w-0 truncate text-sm font-semibold text-cb-ink" title={label}>
                                  {label}
                                </span>
                                <span className="shrink-0 text-[11px] text-cb-gray">
                                  {sub.documents.length}
                                </span>
                                {new_count > 0 && <NewBadge count={new_count} />}
                              </button>
                              {sub.documents.length > 1 && (
                                <ZipButton
                                  scope={key}
                                  label={zip_label}
                                  count={sub.documents.length}
                                  zipping={zipping}
                                  onClick={() =>
                                    run_zip(
                                      key,
                                      zip_label,
                                      sub.documents.map((doc) => ({ doc, folder: [] }))
                                    )
                                  }
                                />
                              )}
                            </div>
                            {sub_open && (
                              <div className="border-t border-black/5 bg-cb-cream/40">
                                {file_rows(sub.documents, "pl-6 sm:pl-[4.5rem]")}
                              </div>
                            )}
                          </div>
                        );
                      })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <FilePreviewModal
        isOpen={!!preview}
        onClose={() => set_preview(null)}
        name={preview?.display_name || ""}
        url={preview?.view_url || null}
        fileType={preview?.type}
        downloadUrl={preview?.download_url || null}
      />
    </>
  );
}
