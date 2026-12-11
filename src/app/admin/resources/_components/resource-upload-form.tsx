// src/app/admin/resources/_components/resource-upload-form.tsx
"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, UploadCloud } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  PARTNER_RESOURCES_BUCKET,
  RESOURCE_ACCEPT,
  RESOURCE_TITLE_MAX,
  formatFileSize,
  resourceMimeType,
  resourceStoragePath,
  titleFromFileName,
  validateResourceFields,
  validateResourceFile,
} from "@/lib/partner-resources-shared";
import { createResource } from "../actions";

// Same control recipes as /admin/referral-partners: navy ink, hairlines, mint focus.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const INPUT =
  "w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm text-cb-navy placeholder:text-slate-400 focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30 disabled:bg-slate-50";
const LABEL = "mb-1.5 block text-sm font-medium text-slate-700";
const BTN = `inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-cb-navy text-white hover:bg-cb-navy/90`;
// Native picker styled as a secondary button so the submit stays the one navy action.
const FILE_INPUT = `block w-full rounded-lg text-sm text-slate-600 file:mr-3 file:rounded-lg file:border file:border-solid file:border-black/10 file:bg-white file:px-3.5 file:py-2 file:text-sm file:font-medium file:text-cb-navy hover:file:bg-slate-50 disabled:opacity-50 ${FOCUS}`;

export function ResourceUploadForm() {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function onPick(f: File | null) {
    setFile(f);
    setFormError(null);
    setFileError(f ? validateResourceFile(f) : null);
    // Start the title from the file name; never overwrite one already typed.
    if (f && !title.trim()) setTitle(titleFromFileName(f.name));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return setFileError("Choose a file.");
    const fe = validateResourceFile(file);
    if (fe) return setFileError(fe);
    const fields = validateResourceFields({ title, description });
    if (!fields.ok) return setFormError(fields.error);
    setFormError(null);
    setBusy(true);

    try {
      // Browser → Storage with the admin's own session: a server action can't
      // carry a file this size. A fresh id per attempt, so a retry never
      // collides with a half-finished upload.
      const id = crypto.randomUUID();
      const { error: upError } = await createClient()
        .storage.from(PARTNER_RESOURCES_BUCKET)
        .upload(resourceStoragePath(id, file.name), file, {
          contentType: resourceMimeType(file.name)!,
          upsert: false,
        });
      if (upError) {
        setFormError(`Upload failed: ${upError.message}`);
        return;
      }

      const res = await createResource({ id, title, description, file_name: file.name });
      if (!res.success) {
        setFormError(res.error ?? "Couldn't save the resource.");
        return;
      }

      toast.success("Resource published");
      setFile(null);
      setTitle("");
      setDescription("");
      if (fileInput.current) fileInput.current.value = "";
      router.refresh();
    } catch (err) {
      setFormError(`Couldn't save the resource — ${err instanceof Error ? err.message : String(err)}. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className={`${CARD} space-y-5`}>
      <h2 className="text-base font-semibold text-cb-navy">Upload a resource</h2>

      <div>
        <label htmlFor="resource-file" className={LABEL}>
          File
        </label>
        <input
          id="resource-file"
          ref={fileInput}
          type="file"
          accept={RESOURCE_ACCEPT}
          disabled={busy}
          onChange={(e) => onPick(e.target.files?.[0] ?? null)}
          className={FILE_INPUT}
        />
        <p className="mt-1.5 text-xs text-slate-500">
          PDF, Word, Excel, PowerPoint, CSV, TXT, PNG or JPG, up to 50 MB
        </p>
        {file && !fileError && (
          <p className="mt-1 text-xs tabular-nums text-slate-600">
            {file.name} · {formatFileSize(file.size)}
          </p>
        )}
        {fileError && <p className="mt-1 text-sm text-red-700">{fileError}</p>}
      </div>

      <div>
        <label htmlFor="resource-title" className={LABEL}>
          Title
        </label>
        <input
          id="resource-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={RESOURCE_TITLE_MAX}
          disabled={busy}
          className={INPUT}
        />
      </div>

      <div>
        <label htmlFor="resource-description" className={LABEL}>
          Description (optional)
        </label>
        <textarea
          id="resource-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
          disabled={busy}
          className={INPUT}
        />
      </div>

      {formError && <p className="text-sm text-red-700">{formError}</p>}

      <button type="submit" className={BTN_PRIMARY} disabled={busy || !file || !!fileError}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
        {busy ? "Uploading…" : "Upload & publish"}
      </button>
    </form>
  );
}
