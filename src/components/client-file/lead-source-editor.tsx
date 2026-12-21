// src/components/client-file/lead-source-editor.tsx
"use client";

// Lead source on the client file's Team card (workspace file + underwriting
// file): shows the recorded source, and "Edit" swaps in the same picker the
// creation forms use. Saved explicitly (not on change) because "Other" takes
// typed text.

import { useState } from "react";
import { setLeadSource } from "@/app/advisor/dashboard/clients/[id]/actions";
import { LeadSourceSelect } from "@/components/lead-source-select";
import { formatLeadSource } from "@/lib/lead-source";
import { toast } from "@/lib/toast";

interface LeadSourceEditorProps {
    client_id: string;
    source: string | null;
    detail: string | null;
    /** Called with the values the server actually stored. */
    on_saved: (source: string | null, detail: string | null) => void;
}

export function LeadSourceEditor({ client_id, source, detail, on_saved }: LeadSourceEditorProps) {
    // null = not editing
    const [draft, set_draft] = useState<{ source: string; detail: string } | null>(null);
    const [is_saving, set_is_saving] = useState(false);

    if (!draft) {
        return (
            <div className="flex items-center justify-between gap-2">
                <p className={source ? "text-sm font-semibold text-cb-ink" : "text-sm text-cb-ink/40"}>
                    {formatLeadSource(source, detail) || "Not recorded"}
                </p>
                <button
                    type="button"
                    onClick={() => set_draft({ source: source ?? "", detail: detail ?? "" })}
                    className="text-xs font-semibold text-emerald-700 hover:underline"
                >
                    Edit
                </button>
            </div>
        );
    }

    const save = async () => {
        set_is_saving(true);
        try {
            const result = await setLeadSource(client_id, draft.source, draft.detail);
            if (!result.success) {
                toast.error(result.error || "Failed to update lead source");
                return;
            }
            on_saved(result.lead_source ?? null, result.lead_source_detail ?? null);
            toast.success("Lead source updated");
            set_draft(null);
        } catch (err) {
            console.error("❌ Lead source error:", err);
            toast.error("An unexpected error occurred");
        } finally {
            set_is_saving(false);
        }
    };

    return (
        <div className="space-y-2">
            <LeadSourceSelect
                source={draft.source}
                detail={draft.detail}
                onChange={(next_source, next_detail) => set_draft({ source: next_source, detail: next_detail })}
                disabled={is_saving}
            />
            <div className="flex justify-end gap-3">
                <button
                    type="button"
                    onClick={() => set_draft(null)}
                    disabled={is_saving}
                    className="text-xs font-semibold text-cb-ink/50 hover:underline"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    onClick={save}
                    disabled={is_saving}
                    className="text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-60"
                >
                    {is_saving ? "Saving…" : "Save"}
                </button>
            </div>
        </div>
    );
}
