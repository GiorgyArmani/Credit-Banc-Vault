"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "@/lib/toast";
import {
  getPartnerPlusDocUrl,
  resendPartnerPlusWelcome,
  setPartnerPlusActive,
  setPartnerPlusBillingExempt,
} from "../actions";

export interface PartnerPlusRow {
  id: string;
  user_id: string | null;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  company_name: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  billing_exempt: boolean;
  active: boolean;
  provisioning_error: string | null;
  w9_signed_at: string | null;
  voided_check_uploaded_at: string | null;
  onboarding_completed_at: string | null;
  created_at: string;
  has_access: boolean;
  stripe_url: string | null;
}

function date(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";
}

// Ledger look, same recipes as /admin/referral-partners and /admin/reports.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const CARD = "rounded-2xl border border-black/5 bg-white";
const TH = "px-4 pb-2 pt-4 text-left text-xs font-medium text-slate-500";
const TD = "px-4 py-3";

/** Status dot: mint = paying, amber = needs attention, slate = nothing live. */
const STATUS_DOT: Record<string, string> = {
  active: "bg-cb-mint",
  trialing: "bg-cb-mint",
  past_due: "bg-amber-400",
};

export function PartnerPlusManager({ rows }: { rows: PartnerPlusRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const run = (key: string, fn: () => Promise<{ success: boolean; error?: string; url?: string }>, ok?: string) => {
    setBusy(key);
    startTransition(async () => {
      const res = await fn();
      setBusy(null);
      if (!res.success) {
        toast.error(res.error ?? "Something went wrong.");
        return;
      }
      if (res.url) window.open(res.url, "_blank", "noopener,noreferrer");
      if (ok) toast.success(ok);
      router.refresh();
    });
  };

  if (!rows.length) {
    return (
      <div className={`${CARD} p-10 text-center text-sm text-slate-500`}>
        No Partner+ subscribers yet. Signups start at <span className="font-medium text-cb-navy">/partner-plus</span>
      </div>
    );
  }

  return (
    <div className={`${CARD} overflow-x-auto`}>
      <table className="w-full text-left text-sm">
        <thead className="border-b border-black/5">
          <tr>
            <th className={TH}>Rep</th>
            <th className={TH}>Subscription</th>
            <th className={TH}>Paperwork</th>
            <th className={TH}>Desk</th>
            <th className={`${TH} text-right`}>Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/5 text-cb-navy">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className={TD}>
                <p className="font-medium text-cb-navy">
                  {r.first_name} {r.last_name}
                </p>
                <p className="text-slate-600">{r.email}</p>
                {r.company_name && <p className="text-xs text-slate-500">{r.company_name}</p>}
                {r.provisioning_error && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-red-50 px-2 py-1.5 text-xs font-medium text-red-700">
                    <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />
                    Paid but not provisioned: {r.provisioning_error}
                  </p>
                )}
              </td>
              <td className={TD}>
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden
                    className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[r.subscription_status ?? ""] ?? "bg-slate-300"}`}
                  />
                  {/* flex items are blockified, so ::first-letter applies */}
                  <span className="first-letter:uppercase">{(r.subscription_status ?? "none").replace(/_/g, " ")}</span>
                </span>
                <p className="mt-1 text-xs tabular-nums text-slate-500">
                  {r.cancel_at_period_end ? "Cancels" : "Renews"} {date(r.current_period_end)}
                </p>
                {r.stripe_url && (
                  <a
                    href={r.stripe_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`mt-1 inline-flex items-center gap-1 rounded text-xs font-medium text-cb-navy underline decoration-black/20 underline-offset-4 transition-colors hover:decoration-cb-navy ${FOCUS}`}
                  >
                    Stripe <ExternalLink aria-hidden className="h-4 w-4 text-slate-500" />
                  </a>
                )}
              </td>
              <td className={`${TD} text-xs text-slate-600`}>
                <button
                  type="button"
                  disabled={!r.w9_signed_at || busy === `w9-${r.id}`}
                  onClick={() => run(`w9-${r.id}`, () => getPartnerPlusDocUrl(r.id, "w9"))}
                  className={`block rounded font-medium text-cb-navy hover:underline disabled:font-normal disabled:text-slate-500 disabled:no-underline ${FOCUS}`}
                >
                  W-9: {r.w9_signed_at ? `signed ${date(r.w9_signed_at)}` : "not signed"}
                </button>
                <button
                  type="button"
                  disabled={!r.voided_check_uploaded_at || busy === `vc-${r.id}`}
                  onClick={() => run(`vc-${r.id}`, () => getPartnerPlusDocUrl(r.id, "voided_check"))}
                  className={`mt-1 block rounded font-medium text-cb-navy hover:underline disabled:font-normal disabled:text-slate-500 disabled:no-underline ${FOCUS}`}
                >
                  Voided check: {r.voided_check_uploaded_at ? "on file" : "missing"}
                </button>
                <p className="mt-1">{r.onboarding_completed_at ? "Onboarding complete" : "Onboarding pending"}</p>
              </td>
              <td className={TD}>
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden
                    className={`h-2 w-2 shrink-0 rounded-full ${r.has_access ? "bg-cb-mint" : "bg-amber-400"}`}
                  />
                  {r.has_access ? "Open" : "Locked"}
                </span>
                {r.billing_exempt && <p className="mt-1 text-xs text-slate-600">Comped</p>}
                {!r.active && <p className="mt-1 text-xs font-medium text-red-700">Deactivated</p>}
              </td>
              <td className={`${TD} space-y-1.5 text-right`}>
                <ActionButton
                  busy={busy === `active-${r.id}`}
                  onClick={() =>
                    run(`active-${r.id}`, () => setPartnerPlusActive(r.id, !r.active), r.active ? "Desk deactivated" : "Desk reactivated")
                  }
                  danger={r.active}
                >
                  {r.active ? "Deactivate" : "Reactivate"}
                </ActionButton>
                <ActionButton
                  busy={busy === `comp-${r.id}`}
                  onClick={() =>
                    run(`comp-${r.id}`, () => setPartnerPlusBillingExempt(r.id, !r.billing_exempt), r.billing_exempt ? "Comp removed" : "Access comped")
                  }
                >
                  {r.billing_exempt ? "Remove comp" : "Comp access"}
                </ActionButton>
                {r.user_id && (
                  <ActionButton
                    busy={busy === `resend-${r.id}`}
                    onClick={() => run(`resend-${r.id}`, () => resendPartnerPlusWelcome(r.id), "Welcome email sent")}
                  >
                    Resend sign-in link
                  </ActionButton>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ActionButton({
  children,
  onClick,
  busy,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  busy: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`inline-flex w-36 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border bg-white px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${FOCUS} ${
        danger
          ? "border-red-200 text-red-700 hover:bg-red-50"
          : "border-black/10 text-cb-navy hover:bg-slate-50"
      }`}
    >
      {busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin text-slate-500" />}
      {children}
    </button>
  );
}
