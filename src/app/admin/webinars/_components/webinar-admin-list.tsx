// src/app/admin/webinars/_components/webinar-admin-list.tsx
"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Eye, EyeOff, ImagePlus, Loader2, Pencil, PlayCircle, Trash2 } from "lucide-react";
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
import { formatBytes, formatSessionDate, type AdminWebinarView } from "@/lib/webinars-shared";
import { deleteWebinar, setWebinarPublished, setWebinarThumbnail, updateWebinar } from "../actions";
import { prepareThumbnail } from "./prepare-thumbnail";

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

export function WebinarAdminList({ webinars }: { webinars: AdminWebinarView[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", description: "", session_date: "" });
  const [editError, setEditError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<AdminWebinarView | null>(null);
  // One hidden picker shared by every row; thumbFor says which webinar it's for.
  const thumbInput = useRef<HTMLInputElement>(null);
  const [thumbFor, setThumbFor] = useState<string | null>(null);
  const [thumbSaving, setThumbSaving] = useState<string | null>(null);

  function pickThumbnail(id: string) {
    setThumbFor(id);
    if (thumbInput.current) {
      thumbInput.current.value = "";
      thumbInput.current.click();
    }
  }

  async function onThumbPicked(file: File | null) {
    const id = thumbFor;
    setThumbFor(null);
    if (!file || !id) return;
    setThumbSaving(id);
    try {
      const prepared = await prepareThumbnail(file);
      if ("error" in prepared) {
        toast.error(prepared.error);
        return;
      }
      const form = new FormData();
      form.append("id", id);
      form.append("image", prepared.blob, "thumbnail.jpg");
      const res = await setWebinarThumbnail(form);
      if (!res.success) {
        toast.error(res.error ?? "Couldn't save the thumbnail.");
        return;
      }
      toast.success("Thumbnail updated");
      router.refresh();
    } catch (err) {
      toast.error(`Couldn't reach the server: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setThumbSaving(null);
    }
  }

  function run(fn: () => Promise<{ success: boolean; error?: string }>, ok: string, after?: () => void) {
    startTransition(async () => {
      // A thrown action (network drop, deploy mid-request) would otherwise go
      // to the error boundary and blank the page.
      let res: { success: boolean; error?: string };
      try {
        res = await fn();
      } catch (err) {
        toast.error(`Couldn't reach the server: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!res.success) {
        toast.error(res.error ?? "Something went wrong");
        return;
      }
      toast.success(ok);
      after?.();
      router.refresh();
    });
  }

  if (webinars.length === 0) {
    return (
      <div className={CARD}>
        <p className="py-8 text-center text-sm text-slate-500">No webinars uploaded yet</p>
      </div>
    );
  }

  return (
    <>
    <input
      ref={thumbInput}
      type="file"
      accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
      className="hidden"
      onChange={(e) => void onThumbPicked(e.target.files?.[0] ?? null)}
    />
    <div className="divide-y divide-black/5 rounded-2xl border border-black/5 bg-white">
      {webinars.map((w) => (
        <div key={w.id} className="flex gap-4 px-5 py-4 sm:px-6">
          <div className="relative h-20 w-36 shrink-0 overflow-hidden rounded-lg border border-black/5 bg-slate-50">
            {thumbSaving === w.id && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/40 text-white">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            )}
            {w.thumbnail_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- signed URL, not optimizable
              <img src={w.thumbnail_url} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full items-center justify-center">
                <PlayCircle className="h-4 w-4 text-slate-500" />
              </div>
            )}
          </div>

          {editingId === w.id ? (
            <div className="flex-1 space-y-2">
              <input
                aria-label="Title"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                maxLength={200}
                className={INPUT}
              />
              <input
                aria-label="Session date"
                type="date"
                value={draft.session_date}
                onChange={(e) => setDraft({ ...draft, session_date: e.target.value })}
                className={`${INPUT} tabular-nums`}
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
                    startTransition(async () => {
                      let res: { success: boolean; error?: string };
                      try {
                        res = await updateWebinar({ id: w.id, ...draft });
                      } catch (err) {
                        return setEditError(
                          `Couldn't reach the server: ${err instanceof Error ? err.message : String(err)}`
                        );
                      }
                      if (!res.success) return setEditError(res.error ?? "Couldn't save.");
                      toast.success("Webinar updated");
                      setEditingId(null);
                      router.refresh();
                    })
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
                <p className="truncate font-medium text-cb-navy">{w.title}</p>
                {!w.video_url && (
                  <span
                    title="The video file couldn't be found in storage. Delete this entry and re-upload."
                    className="shrink-0 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700"
                  >
                    File missing
                  </span>
                )}
                {!w.is_published && (
                  <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                    Hidden
                  </span>
                )}
              </div>
              <p className="text-xs tabular-nums text-slate-500">
                {[formatSessionDate(w.session_date), formatBytes(w.size_bytes)].filter(Boolean).join(" · ")}
              </p>
              {w.description && <p className="mt-1 line-clamp-2 text-sm text-slate-600">{w.description}</p>}
            </div>
          )}

          {editingId !== w.id && (
            <div className="flex shrink-0 items-start gap-1">
              <button
                type="button"
                className={ICON_BTN}
                title="Edit"
                aria-label="Edit"
                onClick={() => {
                  setEditError(null);
                  setDraft({ title: w.title, description: w.description ?? "", session_date: w.session_date ?? "" });
                  setEditingId(w.id);
                }}
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                type="button"
                className={ICON_BTN}
                title="Change thumbnail"
                aria-label="Change thumbnail"
                disabled={thumbSaving !== null}
                onClick={() => pickThumbnail(w.id)}
              >
                <ImagePlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                className={ICON_BTN}
                disabled={pending}
                title={w.is_published ? "Hide from partners" : "Show to partners"}
                aria-label={w.is_published ? "Hide from partners" : "Show to partners"}
                onClick={() =>
                  run(() => setWebinarPublished(w.id, !w.is_published), w.is_published ? "Hidden from partners" : "Visible to partners")
                }
              >
                {w.is_published ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <button
                type="button"
                className={`${ICON_BTN} hover:bg-red-50 hover:text-red-700`}
                title="Delete"
                aria-label="Delete"
                disabled={pending}
                onClick={() => setToDelete(w)}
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
              The recording is removed for every partner and can’t be recovered. To take it down temporarily, hide it instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                const id = toDelete!.id;
                setToDelete(null);
                run(() => deleteWebinar(id), "Webinar deleted");
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    </>
  );
}
