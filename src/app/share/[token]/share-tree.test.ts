import { describe, expect, it } from "vitest";
import type { SharedDocument } from "@/lib/share-links";
import { buildShareTree, UNFILED_LABEL } from "./share-tree";

function doc(id: string, doc_label: string, folder_label: string | null, is_new = false): SharedDocument {
  return {
    id,
    display_name: `${id}.pdf`,
    doc_label,
    folder_label,
    size: null,
    type: "application/pdf",
    view_url: `/f/${id}`,
    download_url: `/f/${id}?download=1`,
    is_new,
  };
}

const docs = [
  doc("a", "Tax Returns", "Arlington, PLLC"),
  doc("b", "Tax Returns", "Garland, PLLC", true),
  doc("c", "Tax Returns", null),
  doc("d", "Bank Statements", "Arlington, PLLC"),
  doc("e", "Business License", null),
];

const ids = (tree: ReturnType<typeof buildShareTree>) =>
  tree.flatMap((t) => t.subsections.flatMap((s) => s.documents.map((d) => d.id)));

describe("buildShareTree — by document type", () => {
  it("nests type → folder in the order given and drops nothing", () => {
    const tree = buildShareTree(docs);
    expect(tree.map((t) => t.label)).toEqual(["Tax Returns", "Bank Statements", "Business License"]);
    expect(tree[0].subsections.map((s) => s.label)).toEqual(["Arlington, PLLC", "Garland, PLLC", null]);
    expect(tree[0]).toMatchObject({ count: 3, new_count: 1 });
    expect(ids(tree)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("a folder name finds that folder in every document type", () => {
    expect(ids(buildShareTree(docs, "arlington"))).toEqual(["a", "d"]);
  });

  it("requires every word, across type, folder and file name", () => {
    expect(ids(buildShareTree(docs, "  TAX arlington "))).toEqual(["a"]);
    expect(ids(buildShareTree(docs, "e.pdf"))).toEqual(["e"]);
    expect(buildShareTree(docs, "arlington license")).toEqual([]);
  });
});

describe("buildShareTree — by folder", () => {
  it("nests folder → type, A–Z with unfiled last, and drops nothing", () => {
    const tree = buildShareTree(docs, "", "folder");
    expect(tree.map((t) => t.label)).toEqual(["Arlington, PLLC", "Garland, PLLC", UNFILED_LABEL]);
    expect(tree[0].subsections.map((s) => s.label)).toEqual(["Tax Returns", "Bank Statements"]);
    expect(tree[2].subsections.map((s) => s.label)).toEqual(["Tax Returns", "Business License"]);
    expect(ids(tree).sort()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("joins spellings that differ only in case, spacing or punctuation", () => {
    const tree = buildShareTree(
      [
        doc("1", "Tax Returns", "Smiley Dental-Mccart PLLC"),
        doc("2", "Bank Statements", "Smiley Dental - Mccart, PLLC"),
        doc("3", "EIN Letter", "Smiley Dental - Mccart, PLLC"),
      ],
      "",
      "folder"
    );
    expect(tree).toHaveLength(1);
    // Headed by the spelling most files use, not the first one seen.
    expect(tree[0]).toMatchObject({ label: "Smiley Dental - Mccart, PLLC", count: 3 });
  });

  it("never joins names that differ by a legal suffix", () => {
    const tree = buildShareTree(
      [doc("1", "Tax Returns", "Mgmt Company LLC"), doc("2", "Tax Returns", "Mgmt Company PLLC")],
      "",
      "folder"
    );
    expect(tree.map((t) => t.label)).toEqual(["Mgmt Company LLC", "Mgmt Company PLLC"]);
  });

  it("sorts numbered folders as numbers", () => {
    const tree = buildShareTree(
      [doc("1", "T", "Location 10"), doc("2", "T", "Location 2")],
      "",
      "folder"
    );
    expect(tree.map((t) => t.label)).toEqual(["Location 2", "Location 10"]);
  });
});
