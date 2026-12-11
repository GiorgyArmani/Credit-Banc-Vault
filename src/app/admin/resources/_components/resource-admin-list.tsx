// src/app/admin/resources/_components/resource-admin-list.tsx
"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ExternalLink, Eye, EyeOff, FileText, Pencil, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  RESOURCE_TITLE_MAX,
  formatFileSize,
  resourceTypeLabel,
  type PartnerResourceRow,
} from "@/lib/partner-resources-shared";
import { deleteResource, setResourcePublished, updateResource } from "../actions";

type ActionResult = { success: boolean; error?: string };

// Same control recipes as /admin/referral-partners: navy ink, hairlines, mint focus.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const INPUT =
  "w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm text-cb-navy placeholder:text-slate-400 focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30 disabled:bg-slate-50";
const BTN = `inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-cb-navy text-white hover:bg-cb-navy/90`;
const BTN_GHOST = `${BTN} text-slate-600 hover:bg-black/5 hover:text-cb-navy`;
const ICON_BTN = `inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-black/5 hover:text-cb-navy disabled:opacity-50 ${FOCUS}`;

export function ResourceAdminList({ resources }: { resources: PartnerResourceRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", description: "" });
  const [editError, setEditError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<PartnerResourceRow | null>(null);

  function run(fn: () => Promise<ActionResult>, ok: string, onError: (msg: string) => void, after?: () => void) {
    startTransition(async () => {
      // A thrown action (network drop, deploy mid-request) would otherwise go
      // to the error boundary and blank the page.
      let res: ActionResult;
      try {
        res = await fn();
      } catch (err) {
        onError(`Couldn't reach the server: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!res.success) {
        onError(res.error ?? "Something went wrong");
        return;
      }
      toast.success(ok);
      after?.();
      router.refresh();
    });
  }

  if (resources.length === 0) {
    return (
      <div className={CARD}>
        <p className="py-8 text-center text-sm text-slate-500">No resources uploaded yet</p>
      </div>
    );
  }

  return (
    <div className="divide-y divide-black/5 rounded-2xl border border-black/5 bg-white">
      {resources.map((r) => (
        <div key={r.id} className="flex gap-4 px-5 py-4 sm:px-6">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-black/5 bg-slate-50">
            <FileText className="h-4 w-4 text-slate-500" />
          </div>

          {editingId === r.id ? (
            <div className="flex-1 space-y-2">
              <input
                aria-label="Title"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                maxLength={RESOURCE_TITLE_MAX}
                className={INPUT}
              />
              <textarea
                aria-label="Description"
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                rows={2}
                className={INPUT}
              />
              {editError && <p className="text-sm text-red-700">{editError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  className={BTN_PRIMARY}
                  disabled={pending}
                  onClick={() =>
                    run(() => updateResource({ id: r.id, ...draft }), "Resource updated", setEditError, () =>
                      setEditingId(null)
                    )
                  }
                >
                  Save
                </button>
                <button type="button" className={BTN_GHOST} onClick={() => setEditingId(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate font-medium text-cb-navy">{r.title}</p>
                {!r.is_published && (
                  <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                    Hidden
                  </span>
                )}
              </div>
              <p className="truncate text-xs tabular-nums text-slate-500">
                {resourceTypeLabel(r.file_name)} · {formatFileSize(r.size_bytes)} · {r.file_name}
              </p>
              {r.description && <p className="mt-1 line-clamp-2 text-sm text-slate-600">{r.description}</p>}
            </div>
          )}

          {editingId !== r.id && (
            <div className="flex shrink-0 items-start gap-1">
              <a
                href={`/partner/resources/${r.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className={ICON_BTN}
                title="Open file"
                aria-label="Open file"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
              <button
                type="button"
                className={ICON_BTN}
                title="Edit"
                aria-label="Edit"
                onClick={() => {
                  setEditError(null);
                  setDraft({ title: r.title, description: r.description ?? "" });
                  setEditingId(r.id);
                }}
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                type="button"
                className={ICON_BTN}
                disabled={pending}
                title={r.is_published ? "Hide from partners" : "Show to partners"}
                aria-label={r.is_published ? "Hide from partners" : "Show to partners"}
                onClick={() =>
                  run(
                    () => setResourcePublished(r.id, !r.is_published),
                    r.is_published ? "Hidden from partners" : "Visible to partners",
                    toast.error
                  )
                }
              >
                {r.is_published ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <button
                type="button"
                className={`${ICON_BTN} hover:bg-red-50 hover:text-red-700`}
                title="Delete"
                aria-label="Delete"
                disabled={pending}
                onClick={() => setToDelete(r)}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      ))}

      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{toDelete?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The file is removed for every partner and can’t be recovered. To take it down temporarily, hide it instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                const id = toDelete!.id;
                setToDelete(null);
                run(() => deleteResource(id), "Resource deleted", toast.error);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
