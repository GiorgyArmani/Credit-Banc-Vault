// src/app/admin/webinars/_components/webinar-upload-form.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, UploadCloud } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  WEBINARS_BUCKET,
  formatBytes,
  validateWebinarFields,
  validateWebinarFile,
  webinarThumbnailPath,
} from "@/lib/webinars-shared";
import { createWebinar } from "../actions";
import { useDirectUpload } from "./use-direct-upload";
import { captureThumbnail } from "./capture-thumbnail";
import { prepareThumbnail } from "./prepare-thumbnail";

// Same control recipes as /admin/referral-partners: navy ink, hairlines, mint focus.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const INPUT =
  "w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm text-cb-navy placeholder:text-slate-400 focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30 disabled:bg-slate-50";
const LABEL = "mb-1.5 block text-sm font-medium text-slate-700";
const BTN = `inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-cb-navy text-white hover:bg-cb-navy/90`;
const BTN_GHOST = `${BTN} text-slate-600 hover:bg-black/5 hover:text-cb-navy`;
// Native picker styled as a secondary button so the submit stays the one navy action.
const FILE_INPUT = `block w-full rounded-lg text-sm text-slate-600 file:mr-3 file:rounded-lg file:border file:border-solid file:border-black/10 file:bg-white file:px-3.5 file:py-2 file:text-sm file:font-medium file:text-cb-navy hover:file:bg-slate-50 disabled:opacity-50 ${FOCUS}`;

export function WebinarUploadForm() {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const thumbInput = useRef<HTMLInputElement>(null);
  // Optional admin-chosen thumbnail; without one we capture a frame from the video.
  const [thumbBlob, setThumbBlob] = useState<Blob | null>(null);
  const [thumbPreview, setThumbPreview] = useState<string | null>(null);
  const [thumbError, setThumbError] = useState<string | null>(null);
  const [thumbBusy, setThumbBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sessionDate, setSessionDate] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { state, start, cancel, reset: resetUpload } = useDirectUpload();

  // An error is NOT busy: the fields stay editable and Upload retries with a fresh id.
  const busy = state.status === "uploading" || saving;

  useEffect(
    () => () => {
      if (thumbPreview) URL.revokeObjectURL(thumbPreview);
    },
    [thumbPreview]
  );

  async function onPickThumb(f: File | null) {
    setThumbError(null);
    setThumbBlob(null);
    setThumbPreview(null);
    if (!f) return;
    setThumbBusy(true);
    const res = await prepareThumbnail(f);
    setThumbBusy(false);
    if ("error" in res) {
      setThumbError(res.error);
      return;
    }
    setThumbBlob(res.blob);
    setThumbPreview(URL.createObjectURL(res.blob));
  }

  function clearThumb() {
    setThumbBlob(null);
    setThumbPreview(null);
    setThumbError(null);
    if (thumbInput.current) thumbInput.current.value = "";
  }
  const pct = state.bytesTotal ? Math.round((state.bytesSent / state.bytesTotal) * 100) : 0;

  function onPick(f: File | null) {
    setFile(f);
    setFormError(null);
    setFileError(f ? validateWebinarFile(f) : null);
  }

  function reset() {
    setFile(null);
    setFileError(null);
    setTitle("");
    setDescription("");
    setSessionDate("");
    setFormError(null);
    if (fileInput.current) fileInput.current.value = "";
    clearThumb();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setFileError("Choose an MP4 file.");
    const fe = validateWebinarFile(file);
    if (fe) return setFileError(fe);
    const fields = validateWebinarFields({ title, description, session_date: sessionDate });
    if (!fields.ok) return setFormError(fields.error);
    if (thumbError) return setFormError("Fix or remove the thumbnail image first.");
    if (thumbBusy) return setFormError("The thumbnail is still being prepared — try again in a moment.");
    setFormError(null);

    const id = crypto.randomUUID();
    const customThumb = thumbBlob;
    const thumbPromise = customThumb ? Promise.resolve(customThumb) : captureThumbnail(file);

    const ok = await start(file, id);
    if (!ok) return; // failed (error shown in the progress panel) or cancelled

    setSaving(true);
    try {
      let has_thumbnail = false;
      const thumb = await thumbPromise;
      if (thumb) {
        const { error } = await createClient()
          .storage.from(WEBINARS_BUCKET)
          .upload(webinarThumbnailPath(id), thumb, { contentType: "image/jpeg", upsert: false });
        if (error) {
          toast.warning(
            customThumb
              ? `Saved without your thumbnail (${error.message}) — use "Change thumbnail" on the webinar to add it.`
              : `Saved without a thumbnail: ${error.message}`
          );
        } else has_thumbnail = true;
      } else {
        toast.warning("Couldn't capture a thumbnail — the video will show a placeholder.");
      }

      const res = await createWebinar({
        id,
        title,
        description,
        session_date: sessionDate,
        size_bytes: file.size,
        has_thumbnail,
      });
      if (!res.success) {
        setFormError(res.error ?? "Couldn't save the webinar.");
        // Back to idle so the admin can retry with fields preserved.
        resetUpload();
        return;
      }
      toast.success("Webinar published");
      resetUpload();
      reset();
      router.refresh();
    } catch (err) {
      // A thrown server action (network drop, deploy mid-request) must not be
      // silent after a 2 GB upload. The file stays in the bucket as an orphan.
      setFormError(
        `Couldn't save the webinar — ${err instanceof Error ? err.message : String(err)}. Try again.`
      );
      resetUpload();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className={`${CARD} space-y-5`}>
      <h2 className="text-base font-semibold text-cb-navy">Upload a recording</h2>

      <div>
        <label htmlFor="webinar-file" className={LABEL}>
          Video
        </label>
        <input
          id="webinar-file"
          ref={fileInput}
          type="file"
          accept="video/mp4,.mp4"
          disabled={busy}
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
          className={FILE_INPUT}
        />
        <p className="mt-1.5 text-xs text-slate-500">MP4, up to 2 GB</p>
        {file && !fileError && (
          <p className="mt-1 text-xs tabular-nums text-slate-600">
            {file.name} · {formatBytes(file.size)}
          </p>
        )}
        {fileError && <p className="mt-1 text-sm text-red-700">{fileError}</p>}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label htmlFor="webinar-title" className={LABEL}>
            Title
          </label>
          <input
            id="webinar-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            disabled={busy}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="webinar-session-date" className={LABEL}>
            Session date
          </label>
          <input
            id="webinar-session-date"
            type="date"
            value={sessionDate}
            onChange={(e) => setSessionDate(e.target.value)}
            disabled={busy}
            className={`${INPUT} tabular-nums`}
          />
        </div>
      </div>

      <div>
        <label htmlFor="webinar-thumbnail" className={LABEL}>
          Thumbnail image (optional)
        </label>
        <div className="flex items-start gap-3">
          <div className="h-20 w-36 shrink-0 overflow-hidden rounded-lg border border-black/5 bg-slate-50">
            {thumbPreview ? (
              // eslint-disable-next-line @next/next/no-img-element -- local blob preview
              <img src={thumbPreview} alt="Thumbnail preview" className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full items-center justify-center px-2 text-center text-xs text-slate-500">
                {thumbBusy ? "Preparing…" : "A frame from the video"}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <input
              id="webinar-thumbnail"
              ref={thumbInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
              disabled={busy}
              onChange={(e) => void onPickThumb(e.target.files?.[0] ?? null)}
              className={FILE_INPUT}
            />
            <p className="text-xs text-slate-500">JPG, PNG or WebP</p>
            {(thumbBlob || thumbError) && (
              <button type="button" className={BTN_GHOST} disabled={busy} onClick={clearThumb}>
                Use a frame from the video instead
              </button>
            )}
            {thumbError && <p className="text-sm text-red-700">{thumbError}</p>}
          </div>
        </div>
      </div>

      <div>
        <label htmlFor="webinar-description" className={LABEL}>
          Description (optional)
        </label>
        <textarea
          id="webinar-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          disabled={busy}
          className={INPUT}
        />
      </div>

      {state.status !== "idle" && state.status !== "done" && (
        <div className="space-y-2 rounded-lg border border-black/5 bg-slate-50 p-3">
          <div
            role="progressbar"
            aria-label="Upload progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
          >
            <div className="h-full bg-cb-navy" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-xs tabular-nums text-slate-600">
            {pct}% · {formatBytes(state.bytesSent)} of {formatBytes(state.bytesTotal)}
          </p>
          {state.error && <p className="text-sm text-red-700">{state.error}</p>}
          <div className="flex gap-2">
            <button type="button" className={BTN_GHOST} onClick={cancel}>
              {state.status === "error" ? "Dismiss" : "Cancel"}
            </button>
          </div>
        </div>
      )}

      {formError && <p className="text-sm text-red-700">{formError}</p>}

      <button type="submit" className={BTN_PRIMARY} disabled={busy || !file || !!fileError}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
        {saving ? "Saving…" : "Upload & publish"}
      </button>
    </form>
  );
}
