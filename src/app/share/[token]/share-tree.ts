// The lender page's outline, in either of two cuts:
//
//   "type"   — document type → the team's folders → files (how underwriting
//              files it)
//   "folder" — folder → document types → files. On a file organised one folder
//              per entity this is "everything for this entity in one place".
//
// The server already emits documents in display order (resolveShareLink), so
// the "type" cut only nests them and never re-sorts.

import type { SharedDocument } from "@/lib/share-links";

export type ShareView = "type" | "folder";

export const UNFILED_LABEL = "Other files";
const UNFILED_KEY = "\u0000";

export interface ShareSubsection {
  /** null = files the team did not file into a folder ("type" cut only). */
  label: string | null;
  documents: SharedDocument[];
}

export interface ShareSection {
  /** Unique within one tree. */
  key: string;
  label: string;
  subsections: ShareSubsection[];
  count: number;
  new_count: number;
}

/**
 * Folder names are typed by hand, once per document type, so one entity shows
 * up as "Mccart, PLLC", "Mccart PLLC" and "mccart pllc". Case, spacing and
 * punctuation are ignored when matching them up.
 *
 * Legal suffixes are deliberately NOT ignored: "… Management Company LLC" and
 * "… Management Company PLLC" can be two different entities, and showing one
 * entity's documents under another's name is worse than showing a folder twice.
 */
export function folderMergeKey(label: string): string {
  return label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Nest the documents, keeping only those that match `query`.
 *
 * Every word must appear somewhere in the type, folder or file name. Matching
 * the folder is the point: typing an entity's name pulls its folder out of
 * every document type at once.
 */
export function buildShareTree(
  documents: SharedDocument[],
  query = "",
  view: ShareView = "type"
): ShareSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const sections = new Map<string, ShareSection>();
  // Per folder section: how many files carry each spelling of its name.
  const spellings = new Map<string, Map<string, number>>();

  for (const doc of documents) {
    if (words.length > 0) {
      const haystack = `${doc.doc_label} ${doc.folder_label ?? ""} ${doc.display_name}`.toLowerCase();
      if (!words.every((w) => haystack.includes(w))) continue;
    }

    const by_folder = view === "folder";
    const key = !by_folder
      ? doc.doc_label
      : doc.folder_label === null
        ? UNFILED_KEY
        : folderMergeKey(doc.folder_label);
    const sub_label = by_folder ? doc.doc_label : doc.folder_label;

    let section = sections.get(key);
    if (!section) {
      section = {
        key,
        label: by_folder ? (doc.folder_label ?? UNFILED_LABEL) : doc.doc_label,
        subsections: [],
        count: 0,
        new_count: 0,
      };
      sections.set(key, section);
    }
    let sub = section.subsections.find((s) => s.label === sub_label);
    if (!sub) {
      sub = { label: sub_label, documents: [] };
      section.subsections.push(sub);
    }
    sub.documents.push(doc);
    section.count++;
    if (doc.is_new) section.new_count++;

    if (by_folder && doc.folder_label !== null) {
      const seen = spellings.get(key) ?? new Map<string, number>();
      seen.set(doc.folder_label, (seen.get(doc.folder_label) ?? 0) + 1);
      spellings.set(key, seen);
    }
  }

  const tree = [...sections.values()];
  if (view === "type") return tree;

  // A merged folder is headed by its most-used spelling — the one-off variant
  // is usually the typo.
  for (const section of tree) {
    const seen = spellings.get(section.key);
    if (seen) section.label = [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  // A–Z, numbers as numbers (`Location 2` before `Location 10`), unfiled last.
  return tree.sort((a, b) => {
    if ((a.key === UNFILED_KEY) !== (b.key === UNFILED_KEY)) return a.key === UNFILED_KEY ? 1 : -1;
    return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" });
  });
}
