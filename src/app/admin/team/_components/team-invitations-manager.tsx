"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Loader2,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import {
  INVITABLE_ROLES,
  ROLE_LABEL,
  type InvitableRole,
  type InviteState,
} from "@/lib/auth/staff-invite-shared";
import {
  inviteStaffMember,
  resendStaffInvite,
  revokeStaffInvite,
  deleteStaffInvite,
  clearStaffInvite,
  unclearStaffInvite,
  getAdvisorComplianceLinks,
  removeTeamMember,
  restoreTeamMember,
  type MemberHistory,
} from "../actions";
import { FilePreviewModal } from "@/components/file-preview-modal";

export interface InviteRow {
  id: string;
  email: string;
  role: InvitableRole;
  first_name: string | null;
  last_name: string | null;
  note: string | null;
  expires_at: string;
  invited_by_email: string | null;
  send_count: number;
  last_sent_at: string | null;
  created_at: string;
  state: InviteState;
  accepted_at: string | null;
  /**
   * Tidied out of the list by an admin. Orthogonal to `state` — a cleared row
   * is still *accepted*; it is not a fifth state.
   */
  cleared_at: string | null;
}

export interface MemberRow {
  id: string;
  name: string;
  email: string;
  /** The role they hold — or, once removed, the role they HELD. Never 'free'. */
  role: string;
  created_at: string;
  /** Set once an admin removed them. Their access is gone; the record is not. */
  removed_at?: string | null;
  /** advisors.id — what client vaults point at. Null for most underwriters. */
  advisor_id?: string | null;
  /** Holds the catch-all role the stale-file cron reassigns to. */
  is_catch_all?: boolean;
  /** Client vaults currently assigned to them. */
  clients_owned?: number;
  /** Staff advisors only (migration 20260903); null when not applicable or unknown. */
  compliance?: {
    w9_signed_at: string | null;
    w9_file: boolean;
    voided_check_uploaded_at: string | null;
    voided_check_filename: string | null;
    onboarding_completed_at: string | null;
  } | null;
}

/** An active internal advisor who can inherit clients or the catch-all role. */
export interface HandoffTarget {
  advisor_id: string;
  user_id: string;
  name: string;
  clients_owned: number;
  is_catch_all: boolean;
}

type Tab = "invitations" | "members";

// Same control recipes as /admin/referral-partners: navy ink, hairlines, mint focus.
const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const INPUT =
  "w-full rounded-lg border border-black/10 bg-white px-3 py-2 text-sm text-cb-navy placeholder:text-slate-400 focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30 disabled:bg-slate-50";
const LABEL = "mb-1.5 block text-sm font-medium text-slate-700";
const BTN = `inline-flex shrink-0 items-center whitespace-nowrap justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${FOCUS}`;
const BTN_PRIMARY = `${BTN} bg-cb-navy text-white hover:bg-cb-navy/90`;
const BTN_SECONDARY = `${BTN} border border-black/10 bg-white text-cb-navy hover:bg-slate-50`;
const BTN_GHOST = `${BTN} text-slate-600 hover:bg-black/5 hover:text-cb-navy`;
const BTN_DANGER_GHOST = `${BTN} text-red-700 hover:bg-red-50`;
const BTN_DANGER = `${BTN} bg-red-700 text-white hover:bg-red-800`;
const ICON_BTN = `inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-black/5 hover:text-cb-navy disabled:opacity-50 ${FOCUS}`;
const FILE_LINK = `rounded font-medium text-cb-navy underline decoration-transparent underline-offset-4 transition-colors hover:decoration-cb-navy ${FOCUS}`;
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const LIST_CARD = "overflow-hidden rounded-2xl border border-black/5 bg-white";
const SEGMENTED = "inline-flex w-fit flex-wrap rounded-lg border border-black/10 bg-white p-0.5";
const segment = (on: boolean) =>
  `whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${FOCUS} ${
    on ? "bg-cb-navy text-white" : "text-slate-600 hover:text-cb-navy"
  }`;
const PILL = "rounded-md px-2 py-0.5 text-xs font-medium";

/** Status is a dot + text, same meaning everywhere: amber = waiting on someone. */
const STATE_STYLES: Record<InviteState, { label: string; dot: string }> = {
  pending: { label: "Pending", dot: "bg-amber-500" },
  accepted: { label: "Accepted", dot: "bg-cb-navy" },
  expired: { label: "Expired", dot: "bg-slate-300" },
  revoked: { label: "Cancelled", dot: "bg-slate-400" },
};

const ROLE_BADGE: Record<string, string> = {
  admin: "bg-cb-navy text-white",
  advisor: "bg-slate-100 text-slate-700",
  underwriting: "bg-slate-100 text-slate-700",
  setter: "bg-slate-100 text-slate-700",
  // Deliberately a different treatment from `advisor`: these are external
  // people (CPAs, bankers) working their own deals, and an admin scanning this
  // list should be able to tell at a glance which advisors aren't employees.
  partner_advisor: "border border-dashed border-slate-300 text-slate-600",
};

/** Display names for the member list, which shows every staff role — not just
 *  the invitable ones ROLE_LABEL covers. */
const MEMBER_ROLE_LABEL: Record<string, string> = {
  admin: "Admin",
  advisor: "Advisor",
  underwriting: "Underwriting",
  setter: "Setter",
  partner_advisor: "Partner advisor",
};

function StatusDot({ dot, label }: { dot: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      {label}
    </span>
  );
}

function shortDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "in 6 days" / "5 days ago" — an expiry date alone makes the reader do the
 *  arithmetic that decides whether to resend. */
function relativeDays(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const days = Math.round(diff / (24 * 60 * 60 * 1000));
  if (days === 0) return "today";
  if (days > 0) return `in ${days} day${days === 1 ? "" : "s"}`;
  return `${-days} day${days === -1 ? "" : "s"} ago`;
}

export function TeamInvitationsManager({
  invites,
  members,
  handoffTargets,
  currentAdminId,
}: {
  invites: InviteRow[];
  members: MemberRow[];
  handoffTargets: HandoffTarget[];
  currentAdminId: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("invitations");
  const [rows, setRows] = useState<InviteRow[]>(invites);
  const [query, setQuery] = useState("");
  // "cleared" is a view, not an InviteState — see the note on InviteRow.
  const [stateFilter, setStateFilter] = useState<InviteState | "all" | "cleared">("all");

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitableRole>("advisor");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [formOpen, setFormOpen] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Re-sync when the server component re-renders after router.refresh().
  useEffect(() => {
    setRows(invites);
  }, [invites]);

  const q = query.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    const matches =
      !q ||
      r.email.toLowerCase().includes(q) ||
      [r.first_name, r.last_name].filter(Boolean).join(" ").toLowerCase().includes(q);
    if (!matches) return false;
    // "Cleared" is its own view; every other chip — All included — hides them,
    // or clearing a row would have no visible effect.
    if (stateFilter === "cleared") return !!r.cleared_at;
    if (r.cleared_at) return false;
    if (stateFilter !== "all") return r.state === stateFilter;
    return true;
  });

  const clearedCount = rows.filter((r) => r.cleared_at).length;

  const pendingCount = rows.filter((r) => r.state === "pending" && !r.cleared_at).length;

  function flash(msg: string) {
    setNotice(msg);
    setError(null);
    setTimeout(() => setNotice(null), 6000);
  }

  function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await inviteStaffMember({ email, role, firstName, lastName });
      if (!res.success) {
        setError(res.error || "Could not send that invitation");
        return;
      }
      flash(res.warning || `Invitation sent to ${email.trim().toLowerCase()}.`);
      if (res.warning) setError(res.warning);
      setEmail("");
      setFirstName("");
      setLastName("");
      setFormOpen(false);
      router.refresh();
    });
  }

  function run(id: string, fn: () => Promise<{ success: boolean; error?: string }>, ok: string) {
    setError(null);
    setNotice(null);
    setBusyId(id);
    startTransition(async () => {
      const res = await fn();
      setBusyId(null);
      if (!res.success) {
        setError(res.error || "That didn't work");
        return;
      }
      flash(ok);
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* Tabs + invite button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="View" className={SEGMENTED}>
          {(
            [
              ["invitations", `Invitations${pendingCount ? ` (${pendingCount})` : ""}`],
              // Removed members are listed on that tab but not counted here —
              // the number answers "how many people have access", and someone
              // who was removed is precisely who does not.
              ["members", `Team (${members.filter((m) => !m.removed_at).length})`],
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={`${segment(tab === key)} tabular-nums`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "invitations" && (
          <button
            onClick={() => setFormOpen((v) => !v)}
            className={formOpen ? BTN_SECONDARY : BTN_PRIMARY}
          >
            {formOpen ? <X className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
            {formOpen ? "Cancel" : "Invite teammate"}
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="rounded-xl border border-black/5 bg-cb-cream px-4 py-3 text-sm font-medium text-cb-navy">
          {notice}
        </div>
      )}

      {tab === "invitations" && (
        <>
          {formOpen && (
            <form
              onSubmit={handleInvite}
              className={CARD}
            >
              <div className="grid gap-4 md:grid-cols-2">
                <div className="md:col-span-2">
                  <label className={LABEL}>
                    Work email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@creditbanc.com"
                    className={INPUT}
                  />
                  <p className="mt-1.5 text-xs text-slate-500">
                    The invitation only works for this address — it can&apos;t be forwarded and used
                    by someone else.
                  </p>
                </div>

                <div>
                  <label className={LABEL}>
                    First name <span className="font-normal text-slate-500">(optional)</span>
                  </label>
                  <input
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="John"
                    className={INPUT}
                  />
                </div>

                <div>
                  <label className={LABEL}>
                    Last name <span className="font-normal text-slate-500">(optional)</span>
                  </label>
                  <input
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Doe"
                    className={INPUT}
                  />
                </div>

                <div className="md:col-span-2">
                  <label className={LABEL}>
                    Role
                  </label>
                  <div role="group" aria-label="Role" className={SEGMENTED}>
                    {INVITABLE_ROLES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        aria-pressed={role === r}
                        onClick={() => setRole(r)}
                        className={segment(role === r)}
                      >
                        {ROLE_LABEL[r]}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    Admin isn&apos;t invitable by email — promote an existing account instead.
                  </p>
                </div>
              </div>

              <button
                type="submit"
                disabled={isPending}
                className={`mt-5 ${BTN_PRIMARY}`}
              >
                {isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Send invitation
              </button>
            </form>
          )}

          {/* Search + state filter */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name or email…"
                aria-label="Search invitations"
                className={`${INPUT} pl-9`}
              />
            </div>
            <div role="group" aria-label="Status" className={SEGMENTED}>
              {(["all", "pending", "accepted", "expired", "revoked", "cleared"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={stateFilter === s}
                  onClick={() => setStateFilter(s)}
                  // The Cleared chip is hidden until something is cleared —
                  // an empty view nobody has a use for is just noise.
                  hidden={s === "cleared" && clearedCount === 0}
                  className={`${segment(stateFilter === s)} tabular-nums`}
                >
                  {s === "all"
                    ? "All"
                    : s === "cleared"
                      ? `Cleared (${clearedCount})`
                      : STATE_STYLES[s].label}
                </button>
              ))}
            </div>
          </div>

          <div className={LIST_CARD}>
            {filtered.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-cb-navy">
                  {rows.length === 0 ? "No invitations yet" : "Nothing matches that"}
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  {rows.length === 0
                    ? "Invite an advisor, underwriter or setter to get started"
                    : "Try a different search or filter"}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-black/5">
                {filtered.map((r) => {
                  const name = [r.first_name, r.last_name].filter(Boolean).join(" ").trim();
                  const busy = busyId === r.id && isPending;
                  return (
                    <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                      <div className="min-w-[200px] flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-cb-navy">
                            {name || r.email}
                          </span>
                          <span
                            className={`${PILL} ${ROLE_BADGE[r.role] ?? "bg-slate-100 text-slate-700"}`}
                          >
                            {ROLE_LABEL[r.role] ?? r.role}
                          </span>
                          <StatusDot
                            dot={STATE_STYLES[r.state].dot}
                            label={STATE_STYLES[r.state].label}
                          />
                        </div>
                        <div className="mt-1 text-xs text-slate-500">
                          {name && <span className="mr-2">{r.email}</span>}
                          {r.state === "pending" && (
                            <span>Expires {relativeDays(r.expires_at)}</span>
                          )}
                          {r.state === "expired" && (
                            <span>Expired {relativeDays(r.expires_at)}</span>
                          )}
                          {r.state === "accepted" && (
                            <span>Joined {shortDate(r.accepted_at)}</span>
                          )}
                          {r.state === "revoked" && <span>Cancelled</span>}
                          {r.invited_by_email && (
                            <span className="ml-2">
                              · invited by {r.invited_by_email}
                            </span>
                          )}
                          {r.send_count > 1 && (
                            <span className="ml-2 tabular-nums">· sent {r.send_count}×</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {(r.state === "pending" || r.state === "expired") && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              run(r.id, () => resendStaffInvite(r.id), `New link sent to ${r.email}.`)
                            }
                            className={BTN_SECONDARY}
                            title="Sends a brand-new link and kills the old one"
                          >
                            {busy ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Send className="h-4 w-4" />
                            )}
                            Resend
                          </button>
                        )}

                        {r.state === "pending" && (
                          <button
                            disabled={busy}
                            onClick={() =>
                              run(r.id, () => revokeStaffInvite(r.id), `Invitation for ${r.email} cancelled.`)
                            }
                            className={BTN_DANGER_GHOST}
                          >
                            <X className="h-4 w-4" />
                            Cancel
                          </button>
                        )}

                        {/* One gesture, two behaviours. An unused invitation
                            (pending / expired / cancelled) is deleted outright —
                            no account came of it, there is nothing to keep. An
                            ACCEPTED one is only cleared from the list: it is the
                            single record anywhere of who granted that person
                            staff access, so it hides rather than dies. Same icon
                            either way; the confirm word is the honest tell. */}
                        {r.cleared_at ? (
                          <button
                            disabled={busy}
                            onClick={() =>
                              run(r.id, () => unclearStaffInvite(r.id), `Invitation for ${r.email} restored.`)
                            }
                            className={BTN_SECONDARY}
                            title="Put this row back on the list"
                          >
                            {busy ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Undo2 className="h-4 w-4" />
                            )}
                            Restore
                          </button>
                        ) : confirmingDeleteId === r.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              disabled={busy}
                              onClick={() =>
                                r.state === "accepted"
                                  ? run(r.id, () => clearStaffInvite(r.id), `Invitation for ${r.email} cleared.`)
                                  : run(r.id, () => deleteStaffInvite(r.id), "Invitation deleted.")
                              }
                              className={BTN_DANGER}
                            >
                              {r.state === "accepted" ? "Clear" : "Delete"}
                            </button>
                            <button
                              onClick={() => setConfirmingDeleteId(null)}
                              className={BTN_GHOST}
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmingDeleteId(r.id)}
                            className={`${ICON_BTN} hover:text-red-700`}
                            title={
                              r.state === "accepted"
                                ? "Clear from this list — the record is kept"
                                : "Remove this row entirely"
                            }
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}

      {tab === "members" && (
        <MemberList
          members={members}
          handoffTargets={handoffTargets}
          currentAdminId={currentAdminId}
        />
      )}

      <p className="flex items-start gap-2 text-xs leading-relaxed text-slate-500">
        <ShieldCheck className="h-4 w-4 shrink-0 text-slate-500" />
        <span>
          Invitation links are single-use and expire after 7 days. We store only a hash of each
          link, so it can&apos;t be looked up here — if someone loses theirs, hit Resend, which
          issues a new link and immediately invalidates the old one.
        </span>
      </p>
    </div>
  );
}

/** Roles this page can remove — mirrors REMOVABLE_ROLES in actions.ts, which is
 *  the real guard. Hiding the button is a courtesy, not the enforcement. */
const REMOVABLE = new Set(["advisor", "underwriting", "setter"]);

/**
 * The team list: who has access now, and who used to.
 *
 * Removed members are kept visible in their own section rather than filtered
 * away. A removal that leaves no trace is indistinguishable from a person who
 * was never here, and the only way back from one is the Restore button below.
 */
function MemberList({
  members,
  handoffTargets,
  currentAdminId,
}: {
  members: MemberRow[];
  handoffTargets: HandoffTarget[];
  currentAdminId: string;
}) {
  const router = useRouter();
  const [removing, setRemoving] = useState<MemberRow | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const active = members.filter((m) => !m.removed_at);
  const removed = members.filter((m) => m.removed_at);

  async function restore(m: MemberRow) {
    setBusyId(m.id);
    setNotice(null);
    const res = await restoreTeamMember(m.id);
    setBusyId(null);
    if (!res.success) {
      setNotice({ tone: "bad", text: res.error || "Could not restore that account." });
      return;
    }
    setNotice({
      tone: "ok",
      text: res.warning || `${m.name} has their access back. Their old clients stayed where they are.`,
    });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            notice.tone === "ok"
              ? "border-black/5 bg-cb-cream text-cb-navy"
              : "border-red-200 bg-red-50 text-red-700"
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className={LIST_CARD}>
        {active.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">No staff accounts yet</p>
        ) : (
          <ul className="divide-y divide-black/5">
            {active.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-[200px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-cb-navy">{m.name}</span>
                    <span className={`${PILL} ${ROLE_BADGE[m.role] ?? "bg-slate-100 text-slate-700"}`}>
                      {MEMBER_ROLE_LABEL[m.role] ?? m.role}
                    </span>
                    {m.is_catch_all && (
                      <span
                        className={`${PILL} border border-black/10 text-cb-navy`}
                        title="Stale files are automatically reassigned to this advisor"
                      >
                        Catch-all
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-slate-500">
                    {m.email} · joined {shortDate(m.created_at)}
                    {(m.clients_owned ?? 0) > 0 && (
                      <> · {m.clients_owned} client{m.clients_owned === 1 ? "" : "s"}</>
                    )}
                  </div>
                  {m.compliance && <AdvisorCompliance member={m} />}
                </div>

                {REMOVABLE.has(m.role) && m.id !== currentAdminId && (
                  <button
                    onClick={() => {
                      setNotice(null);
                      setRemoving(m);
                    }}
                    className={BTN_GHOST}
                  >
                    <UserMinus className="h-4 w-4" />
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {removed.length > 0 && (
        <div className={LIST_CARD}>
          <p className="border-b border-black/5 bg-cb-cream px-5 py-2.5 text-xs font-medium tabular-nums text-slate-500">
            Removed ({removed.length})
          </p>
          <ul className="divide-y divide-black/5">
            {removed.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-[200px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-500 line-through">{m.name}</span>
                    <span className={`${PILL} bg-slate-100 text-slate-500`}>
                      {MEMBER_ROLE_LABEL[m.role] ?? m.role}
                    </span>
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-slate-500">
                    {m.email} · removed {shortDate(m.removed_at ?? null)}
                  </div>
                </div>
                <button
                  onClick={() => restore(m)}
                  disabled={busyId === m.id}
                  className={BTN_SECONDARY}
                >
                  {busyId === m.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Undo2 className="h-4 w-4" />
                  )}
                  Restore access
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {removing && (
        <RemoveMemberModal
          member={removing}
          targets={handoffTargets.filter((t) => t.user_id !== removing.id)}
          onClose={() => setRemoving(null)}
          onDone={(text) => {
            setRemoving(null);
            setNotice({ tone: "ok", text });
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

/**
 * The removal dialog.
 *
 * Two questions, asked separately because they have different right answers:
 * who takes their clients, and — if they hold it — who inherits the catch-all
 * role. Neither is pre-filled. Defaulting the client handoff to the catch-all
 * advisor would quietly turn "someone left" into "these files went stale",
 * which is a different thing that already has its own automation.
 */
function RemoveMemberModal({
  member,
  targets,
  onClose,
  onDone,
}: {
  member: MemberRow;
  targets: HandoffTarget[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const clients = member.clients_owned ?? 0;
  const needsHandoff = !!member.advisor_id && clients > 0;

  const [mode, setMode] = useState<"unassign" | "transfer">("unassign");
  const [toAdvisorId, setToAdvisorId] = useState("");
  const [successorId, setSuccessorId] = useState("");
  const [kept, setKept] = useState<MemberHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit() {
    setError(null);
    if (mode === "transfer" && !toAdvisorId) {
      setError("Choose the advisor taking their clients.");
      return;
    }
    if (member.is_catch_all && !successorId) {
      setError("Choose who takes over as catch-all advisor.");
      return;
    }

    startTransition(async () => {
      const res = await removeTeamMember({
        memberId: member.id,
        handoff: mode === "transfer" ? { mode: "transfer", toAdvisorId } : { mode: "unassign" },
        catchAllSuccessorId: member.is_catch_all ? successorId : undefined,
      });

      if (!res.success) {
        setError(res.error || "Could not remove that member.");
        return;
      }

      // A refused delete is a SUCCESS with a different outcome, not a failure —
      // but the admin asked for the account to be deleted, so saying "removed"
      // and stopping there would be a quiet lie. Show what was kept and why,
      // and make them dismiss it.
      if (res.outcome === "revoked" && res.keptBecause && res.keptBecause.length > 0) {
        setKept(res.keptBecause);
        return;
      }

      const moved =
        (res.clientsMoved ?? 0) > 0
          ? ` ${res.clientsMoved} client${res.clientsMoved === 1 ? "" : "s"} ${
              res.handoffLabel === "Unassigned"
                ? "are now unassigned — find them under Unassigned in the pipeline."
                : `moved to ${res.handoffLabel}.`
            }`
          : "";

      onDone(
        res.outcome === "deleted"
          ? `${member.name}'s account was deleted.${moved}`
          : `${member.name} no longer has access.${moved}`
      );
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-lg rounded-2xl border border-black/5 bg-white">
        <div className="flex items-start justify-between border-b border-black/5 px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-cb-navy">
              {kept ? "Access removed — account kept" : `Remove ${member.name}?`}
            </h3>
            <p className="mt-0.5 text-sm text-slate-500">
              {MEMBER_ROLE_LABEL[member.role] ?? member.role} · {member.email}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className={ICON_BTN}>
            <X className="h-4 w-4" />
          </button>
        </div>

        {kept ? (
          <div className="space-y-3 px-5 py-4">
            <p className="text-sm leading-relaxed text-slate-600">
              {member.name} can no longer sign in, but their account was kept rather than deleted —
              deleting it would have erased work that is still referenced on live client files:
            </p>
            <ul className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium tabular-nums text-amber-900">
              {kept.map((h) => (
                <li key={h.label}>
                  {h.count} {h.label}
                  {h.count === 1 ? "" : "s"}
                </li>
              ))}
            </ul>
            <p className="text-xs leading-relaxed text-slate-500">
              Their name stays on that work. You can bring them back any time with Restore access.
            </p>
            <button
              onClick={() => onDone(`${member.name} no longer has access.`)}
              className={`w-full ${BTN_PRIMARY}`}
            >
              Got it
            </button>
          </div>
        ) : (
          <div className="space-y-4 px-5 py-4">
            <p className="text-sm leading-relaxed text-slate-600">
              They&apos;ll be signed out and locked out immediately. If they&apos;ve written notes or
              approved documents, the account is kept so their name stays on that work; otherwise
              it&apos;s deleted outright.
            </p>

            {needsHandoff && (
              <div>
                <p className="mb-2 text-sm font-medium tabular-nums text-cb-navy">
                  Their {clients} client{clients === 1 ? "" : "s"}
                </p>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-black/10 px-3.5 py-2.5 transition-colors hover:bg-slate-50">
                  <input
                    type="radio"
                    checked={mode === "unassign"}
                    onChange={() => setMode("unassign")}
                    className="mt-0.5 accent-cb-navy"
                  />
                  <span>
                    <span className="block text-sm font-medium text-cb-navy">Leave unassigned</span>
                    <span className="block text-xs text-slate-500">
                      They show up under Unassigned in the pipeline for you to hand out by hand.
                    </span>
                  </span>
                </label>
                <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border border-black/10 px-3.5 py-2.5 transition-colors hover:bg-slate-50">
                  <input
                    type="radio"
                    checked={mode === "transfer"}
                    onChange={() => setMode("transfer")}
                    className="mt-0.5 accent-cb-navy"
                  />
                  <span className="flex-1">
                    <span className="block text-sm font-medium text-cb-navy">Give them to</span>
                    <select
                      value={toAdvisorId}
                      onChange={(e) => {
                        setToAdvisorId(e.target.value);
                        setMode("transfer");
                      }}
                      className={`mt-1.5 ${INPUT}`}
                    >
                      <option value="">Choose an advisor…</option>
                      {targets.map((t) => (
                        <option key={t.advisor_id} value={t.advisor_id}>
                          {t.name} ({t.clients_owned} client{t.clients_owned === 1 ? "" : "s"})
                          {t.is_catch_all ? " · catch-all" : ""}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
              </div>
            )}

            {member.is_catch_all && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3">
                <p className="flex items-center gap-1.5 text-sm font-medium text-amber-900">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  They&apos;re the catch-all advisor
                </p>
                <p className="mt-1 text-xs leading-relaxed text-amber-900">
                  Stale files are automatically reassigned to them. Someone else has to take that
                  over, or the reassignment job stops working.
                </p>
                <select
                  value={successorId}
                  onChange={(e) => setSuccessorId(e.target.value)}
                  aria-label="New catch-all advisor"
                  className={`mt-2 ${INPUT}`}
                >
                  <option value="">Choose the new catch-all advisor…</option>
                  {targets.map((t) => (
                    <option key={t.advisor_id} value={t.advisor_id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {error && <p className="text-sm font-medium text-red-700">{error}</p>}

            <div className="flex gap-2">
              <button
                onClick={onClose}
                className={`flex-1 ${BTN_SECONDARY}`}
              >
                Cancel
              </button>
              <button
                onClick={submit}
                disabled={isPending}
                className={`flex-1 ${BTN_DANGER}`}
              >
                {isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UserMinus className="h-4 w-4" />
                )}
                Remove
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * W-9 + voided-check status for a staff advisor, with in-app preview.
 *
 * Mirrors the partner card on /admin/referral-partners. "Grandfathered" is an
 * advisor the migration stamped complete with neither document on file — the
 * label is what tells an admin to go chase the paperwork by hand.
 */
function AdvisorCompliance({ member }: { member: MemberRow }) {
  const c = member.compliance!;
  const [links, setLinks] = useState<{ w9_url?: string | null; voided_check_url?: string | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(null);

  const w9Done = !!c.w9_signed_at;
  const checkDone = !!c.voided_check_uploaded_at;
  const grandfathered = !!c.onboarding_completed_at && !w9Done && !checkDone;

  async function fetchLinks() {
    setLoading(true);
    try {
      const res = await getAdvisorComplianceLinks(member.id);
      if (res.success) setLinks({ w9_url: res.w9_url, voided_check_url: res.voided_check_url });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums">
      {c.onboarding_completed_at ? (
        <StatusDot dot="bg-slate-400" label={grandfathered ? "Grandfathered" : "Paperwork complete"} />
      ) : (
        <StatusDot dot="bg-amber-500" label="Workspace locked" />
      )}
      <span className={w9Done ? "font-medium text-cb-navy" : "text-slate-500"}>
        {w9Done ? `W-9 signed ${shortDate(c.w9_signed_at as string)}` : "W-9 not signed"}
      </span>
      <span className={checkDone ? "font-medium text-cb-navy" : "text-slate-500"}>
        {checkDone
          ? `Voided check ${shortDate(c.voided_check_uploaded_at as string)}`
          : "No voided check"}
      </span>

      {(w9Done || checkDone) &&
        (links ? (
          <span className="flex flex-wrap gap-3">
            {links.w9_url ? (
              <button
                type="button"
                onClick={() => setPreview({ name: `W-9 — ${member.name}.pdf`, url: links.w9_url as string })}
                className={FILE_LINK}
              >
                Open W-9
              </button>
            ) : (
              w9Done && <span className="text-slate-500">W-9 file pending</span>
            )}
            {links.voided_check_url ? (
              <button
                type="button"
                onClick={() =>
                  setPreview({
                    name: c.voided_check_filename || "Voided check",
                    url: links.voided_check_url as string,
                  })
                }
                className={FILE_LINK}
              >
                Open voided check
              </button>
            ) : (
              checkDone && <span className="text-slate-500">Check file missing</span>
            )}
          </span>
        ) : (
          <button
            type="button"
            onClick={fetchLinks}
            disabled={loading}
            className={`inline-flex items-center gap-1.5 disabled:opacity-50 ${FILE_LINK}`}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            View documents
          </button>
        ))}

      <FilePreviewModal
        isOpen={!!preview}
        onClose={() => setPreview(null)}
        name={preview?.name ?? ""}
        url={preview?.url ?? null}
      />
    </div>
  );
}
