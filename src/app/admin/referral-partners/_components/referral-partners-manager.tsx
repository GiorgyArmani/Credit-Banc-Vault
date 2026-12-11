"use client";

import { useState, useEffect, useTransition } from "react";
import {
  Plus,
  Check,
  X,
  Pencil,
  Loader2,
  Search,
  Copy,
  Mail,
  ChevronDown,
  Link2Off,
  PauseCircle,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Briefcase,
  FileCheck2,
  Power,
  Download,
} from "lucide-react";
import { BulkOnboarding } from "./bulk-onboarding";
import { FilePreviewModal } from "@/components/file-preview-modal";
import {
  addReferralPartner,
  renameReferralPartner,
  setReferralPartnerActive,
  updateReferralPartnerProfile,
  getPartnerComplianceLinks,
  inviteReferralPartnerToPortal,
  revokeReferralPartnerPortal,
  setPartnerDealDesk,
  deleteReferralPartner,
} from "../actions";

export interface PartnerRow {
  id: string;
  name: string;
  slug: string | null;
  active: boolean;
  email: string | null;
  phone: string | null;
  company: string | null;
  notes: string | null;
  commission_type: "percent" | "flat" | null;
  commission_value: number | null;
  portal_enabled: boolean;
  /** This partner works their own deals through the advisor tooling in the
   *  partner portal (role partner_advisor + an advisors row). */
  deal_desk_enabled: boolean;
  /** Deal-desk compliance. All null for a referrals-only partner, who has no
   *  paperwork: a partner_advisor signs a W-9 and uploads a voided check before
   *  their desk unlocks. `onboarding_completed_at` is the gate itself. */
  w9_signed_at: string | null;
  voided_check_uploaded_at: string | null;
  voided_check_filename: string | null;
  onboarding_completed_at: string | null;
  has_login: boolean;
  invited_at: string | null;
  /** NULL while they've been invited but haven't chosen a password yet. */
  password_set_at: string | null;
  last_login_at: string | null;
  referral_count: number;
  funded_count: number;
  /** Newest deal from this partner in the Vault (file or new round); null = none. */
  last_deal_at: string | null;
}

type Filter =
  | "all"
  | "sending"
  | "stale"
  | "never"
  | "not-accepted"
  | "portal"
  | "no-link"
  | "no-commission";

/** A partner whose last deal is older than this is "stale". */
const STALE_DAYS = 60;

type Activity = "sending" | "stale" | "never";

function activityOf(r: PartnerRow, now = Date.now()): Activity {
  if (!r.last_deal_at) return "never";
  return now - Date.parse(r.last_deal_at) <= STALE_DAYS * 86_400_000 ? "sending" : "stale";
}

/** Portal invite sent but the partner never set a password. */
const notAccepted = (r: PartnerRow) => r.portal_enabled && !r.password_set_at;

function accountLabel(r: PartnerRow): string {
  if (!r.portal_enabled) return "No portal";
  return r.password_set_at ? "Active" : "Invite pending";
}

const ACTIVITY_LABEL: Record<Activity, string> = {
  sending: "Sending",
  stale: "Stale",
  never: "Never sent",
};

const fmtDate = (iso: string | null) =>
  // Fixed time zone so the server render and the browser agree (hydration).
  iso
    ? new Date(iso).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "America/New_York",
      })
    : "";

/** CSV for Luigi's check-ins, in the on-screen order. */
function downloadPartnersCsv(rows: PartnerRow[]) {
  const cell = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [
    ["Name", "Company", "Email", "Phone", "Referred", "Funded", "Last deal", "Activity", "Account", "Active"],
    ...rows.map((r) => [
      r.name,
      r.company,
      r.email,
      r.phone,
      r.referral_count,
      r.funded_count,
      r.last_deal_at ? r.last_deal_at.slice(0, 10) : "",
      ACTIVITY_LABEL[activityOf(r)],
      accountLabel(r),
      r.active ? "yes" : "no",
    ]),
  ].map((l) => l.map(cell).join(","));
  const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `referral-partners-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** PDF call sheet: the given rows grouped sending → stale → never sent, quietest first. */
async function downloadPartnersPdf(rows: PartnerRow[], scope: string) {
  const [{ pdf }, { ReferralPartnersPDF }] = await Promise.all([
    import("@react-pdf/renderer"),
    import("@/components/pdf/referral-partners-pdf"),
  ]);
  const now = Date.now();
  const toRow = (r: PartnerRow) => ({
    name: r.name,
    company: r.company,
    email: r.email,
    phone: r.phone,
    referred: r.referral_count,
    funded: r.funded_count,
    lastDeal: fmtDate(r.last_deal_at),
    account: accountLabel(r),
  });
  const pick = (a: Activity) =>
    rows
      .filter((r) => activityOf(r, now) === a)
      .sort((x, y) => (x.last_deal_at ?? "").localeCompare(y.last_deal_at ?? "") || x.name.localeCompare(y.name))
      .map(toRow);
  const sections = [
    { title: "Sending deals", subtitle: `Last deal within ${STALE_DAYS} days — thank and keep warm.`, rows: pick("sending") },
    { title: "Stale", subtitle: `Sent deals before, nothing in ${STALE_DAYS}+ days — quietest first.`, rows: pick("stale") },
    { title: "Never sent a deal", subtitle: "No deal in the Vault yet. \"Invite pending\" = never accepted the portal invite.", rows: pick("never") },
  ];
  const stamp = new Date().toISOString().slice(0, 10);
  const blob = await pdf(
    <ReferralPartnersPDF generatedAt={fmtDate(new Date().toISOString())} scope={scope} sections={sections} />
  ).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `referral-partners-${stamp}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

// 103 partners and growing. A single scrolling list buries the controls that
// matter (search, filters, bulk onboarding) under a wall of rows and gives no
// sense of how far through you are.
const PAGE_SIZE = 20;

function referralUrl(marketingUrl: string, slug: string) {
  return `${marketingUrl}/referral-partner?referral_partner=${encodeURIComponent(slug)}`;
}

// One recipe per control so the page has one look: navy ink, hairlines, mint focus.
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
const ICON_BTN = `inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-black/5 hover:text-cb-navy disabled:opacity-50 ${FOCUS}`;

/** The signature: one dot per partner, same meaning everywhere on the page. */
const ACTIVITY_DOT: Record<Activity, string> = {
  sending: "bg-cb-mint",
  stale: "bg-amber-400",
  never: "bg-slate-300",
};
const ACTIVITIES: Activity[] = ["sending", "stale", "never"];

const MORE_FILTERS: [Filter, string][] = [
  ["not-accepted", "Invite not accepted"],
  ["portal", "Invited to the portal"],
  ["no-link", "No referral link"],
  ["no-commission", "Sending, no commission set"],
];

function commissionLabel(r: PartnerRow): string {
  if (!r.commission_type || r.commission_value === null) return "Not set";
  return r.commission_type === "percent"
    ? `${r.commission_value}% of funded`
    : `$${r.commission_value.toLocaleString("en-US")} flat`;
}

export function ReferralPartnersManager({
  initial,
  marketingUrl,
}: {
  initial: PartnerRow[];
  marketingUrl: string;
}) {
  const [rows, setRows] = useState<PartnerRow[]>(initial);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sortByLastDeal, setSortByLastDeal] = useState(false);
  const [page, setPage] = useState(1);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Re-sync when the server component re-renders (router.refresh() after a bulk
  // import). Without this the list keeps the snapshot it mounted with, and the
  // freshly imported emails are invisible to the invite step.
  useEffect(() => {
    setRows(initial);
  }, [initial]);

  const q = query.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    const matchesQuery =
      !q ||
      r.name.toLowerCase().includes(q) ||
      (r.slug ?? "").toLowerCase().includes(q) ||
      (r.email ?? "").toLowerCase().includes(q) ||
      (r.company ?? "").toLowerCase().includes(q);
    if (!matchesQuery) return false;
    if (filter === "sending" || filter === "stale" || filter === "never")
      return activityOf(r) === filter;
    if (filter === "not-accepted") return notAccepted(r);
    if (filter === "portal") return r.portal_enabled;
    if (filter === "no-link") return !r.slug;
    // Partners who have sent deals but have no commission terms recorded.
    if (filter === "no-commission")
      return r.referral_count > 0 && (!r.commission_type || r.commission_value === null);
    return true;
  });
  // Oldest last deal first = who to call; partners with no Vault deal go last.
  if (sortByLastDeal) {
    filtered.sort((a, b) => {
      if (!a.last_deal_at || !b.last_deal_at) return a.last_deal_at ? -1 : b.last_deal_at ? 1 : 0;
      return Date.parse(a.last_deal_at) - Date.parse(b.last_deal_at);
    });
  }

  const activeCount = rows.filter((r) => r.active).length;
  const activityCounts = { sending: 0, stale: 0, never: 0 };
  for (const r of rows) activityCounts[activityOf(r)] += 1;
  const notAcceptedCount = rows.filter(notAccepted).length;
  const [exportingPdf, setExportingPdf] = useState(false);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  // Clamp rather than reset: deactivating the last row on page 6 should land you
  // on page 5, not throw you back to the top of the list.
  const safePage = Math.min(page, pageCount);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(pageStart, pageStart + PAGE_SIZE);

  // A new search or filter re-shapes the list under you; staying on page 4 of a
  // result set that now has one page reads as "no results".
  useEffect(() => {
    setPage(1);
    setExpandedId(null);
    setConfirmingDeleteId(null);
  }, [query, filter, sortByLastDeal]);

  function goToPage(n: number) {
    setPage(Math.min(Math.max(1, n), pageCount));
    // An open editor — or an armed delete — belongs to a row that's about to
    // leave the screen.
    setExpandedId(null);
    setConfirmingDeleteId(null);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function patchRow(id: string, patch: Partial<PartnerRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  /**
   * Create a partner, optionally inviting them to the portal in the same click.
   *
   * `andInvite` is the whole manual-onboarding path in one action: create with a
   * name + email, mint the slug, provision the login and send the set-password
   * link. Without it, onboarding one partner is add → find the row → expand →
   * type email → save → invite.
   *
   * `withDealDesk` decides WHICH KIND of partner is being invited, at the moment
   * of invite. We almost always know from the first conversation — a CPA who
   * will only ever pass a link, or someone who intends to submit files — and
   * invite-then-toggle meant the second kind got a welcome email for a portal
   * that did not yet have their desk in it, and no compliance steps to do.
   */
  function handleAdd(andInvite = false, withDealDesk = false) {
    const name = newName.replace(/\s+/g, " ").trim();
    const email = newEmail.trim().toLowerCase();
    // Buttons stay enabled; an incomplete form gets an error, never a dead button.
    if (!name) {
      setError("Enter the partner's name");
      return;
    }
    if (andInvite && !email) {
      setError("Add an email to invite this partner");
      return;
    }
    setError(null);
    setNotice(null);

    startTransition(async () => {
      const res = await addReferralPartner(name, { email: email || null });
      if (!res.success) {
        setError(res.error || "Failed to add partner");
        return;
      }

      const stored = res.name || name;
      const id = res.id;

      // Invite BEFORE touching local state, so the row lands in its final shape
      // rather than flickering from "no portal" to "invited".
      let invited = false;
      if (andInvite && id) {
        const inv = await inviteReferralPartnerToPortal(id, { withDealDesk });
        if (inv.success) {
          invited = true;
          setNotice(
            withDealDesk
              ? `${stored} created and invited as a Tier 2 partner — they'll sign a W-9 and add a voided check before they can submit deals.`
              : `${stored} created and invited as a Tier 1 partner — sign-in link sent to ${email}.`
          );
        } else {
          setError(
            `${stored} was created, but the invite failed: ${inv.error ?? "unknown error"}`
          );
        }
      } else {
        setNotice(`${stored} created`);
      }

      const now = new Date().toISOString();
      setRows((prev) => {
        const existing = prev.find(
          (r) => r.name.toLowerCase() === stored.toLowerCase()
        );
        if (existing) {
          return prev
            .map((r) =>
              r.id === existing.id
                ? {
                    ...r,
                    active: true,
                    // The server fills a blank email but won't overwrite one.
                    email: r.email ?? (email || null),
                    slug: r.slug ?? res.slug ?? null,
                    portal_enabled: invited || r.portal_enabled,
                    has_login: invited || r.has_login,
                    invited_at: invited ? now : r.invited_at,
                  }
                : r
            )
            .sort((a, b) => a.name.localeCompare(b.name));
        }
        return [
          ...prev,
          {
            // The real row id, not a placeholder — every row action (deactivate,
            // delete, invite) addresses the database by it.
            id: id ?? `tmp-${stored}`,
            name: stored,
            slug: res.slug ?? null,
            active: true,
            email: email || null,
            phone: null,
            company: null,
            notes: null,
            commission_type: null,
            commission_value: null,
            portal_enabled: invited,
            // Referrals-only unless this was an explicit "invite as deal desk"
            // — which is still a deliberate decision, just made a step earlier.
            deal_desk_enabled: invited && withDealDesk,
            // A partner invited to the desk owes the paperwork from minute one.
            w9_signed_at: null,
            voided_check_uploaded_at: null,
            voided_check_filename: null,
            onboarding_completed_at: null,
            has_login: invited,
            invited_at: invited ? now : null,
            password_set_at: null,
            last_login_at: null,
            referral_count: 0,
            funded_count: 0,
            last_deal_at: null,
          },
        ].sort((a, b) => a.name.localeCompare(b.name));
      });

      setNewName("");
      setNewEmail("");
      // Surface the partner you just made instead of leaving them buried
      // somewhere on page 4 of an alphabetical list.
      setQuery(stored);
    });
  }

  function handleRename(id: string) {
    const name = editingName.replace(/\s+/g, " ").trim();
    if (!name) return;
    setError(null);
    startTransition(async () => {
      const res = await renameReferralPartner(id, name);
      if (!res.success) {
        setError(res.error || "Failed to rename");
        return;
      }
      setRows((prev) =>
        prev
          .map((r) => (r.id === id ? { ...r, name } : r))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setEditingId(null);
      setEditingName("");
    });
  }

  function handleToggle(id: string, active: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await setReferralPartnerActive(id, active);
      if (!res.success) {
        setError(res.error || "Failed to update");
        return;
      }
      patchRow(id, { active });
    });
  }

  function handleInvite(r: PartnerRow, withDealDesk = false) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await inviteReferralPartnerToPortal(r.id, { withDealDesk });
      if (!res.success) {
        setError(res.error || "Could not invite");
        return;
      }
      patchRow(r.id, {
        portal_enabled: true,
        has_login: true,
        invited_at: new Date().toISOString(),
        deal_desk_enabled: withDealDesk || r.deal_desk_enabled,
      });
      setNotice(
        withDealDesk
          ? `${r.name} invited as a Tier 2 partner — they'll sign a W-9 and add a voided check before they can submit deals.`
          : `${r.name} invited as a Tier 1 partner — sign-in link sent to ${r.email}.`
      );
    });
  }

  function handleRevoke(id: string) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await revokeReferralPartnerPortal(id);
      if (!res.success) {
        setError(res.error || "Could not pause access");
        return;
      }
      patchRow(id, { portal_enabled: false });
    });
  }

  function handleDealDesk(r: PartnerRow, enabled: boolean) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await setPartnerDealDesk(r.id, enabled);
      if (!res.success) {
        setError(res.error || "Could not change the partner tier");
        return;
      }
      patchRow(r.id, { deal_desk_enabled: enabled });
      setNotice(
        enabled
          ? `${r.name} is now Tier 2 — they can submit their own deals.`
          : `${r.name} is back to Tier 1 — referrals only.`
      );
    });
  }

  function handleDelete(r: PartnerRow) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await deleteReferralPartner(r.id);
      if (!res.success) {
        // Most failures are "this partner has referrals — deactivate instead".
        // Disarm so the message isn't hidden behind a live Yes button.
        setConfirmingDeleteId(null);
        setError(res.error || "Could not delete");
        return;
      }
      setRows((prev) => prev.filter((x) => x.id !== r.id));
      setExpandedId(null);
      setConfirmingDeleteId(null);
      setNotice(`Deleted ${res.name || r.name}`);
    });
  }

  async function copyLink(r: PartnerRow) {
    if (!r.slug) return;
    try {
      await navigator.clipboard.writeText(referralUrl(marketingUrl, r.slug));
      setCopiedId(r.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      /* clipboard blocked — the link is visible in the detail panel */
    }
  }

  const isMoreFilter = MORE_FILTERS.some(([k]) => k === filter);

  return (
    <div>
      {/* Activity at a glance: the numbers this page exists to chase. */}
      <section
        aria-label="Partner activity"
        className="mb-6 rounded-2xl border border-black/5 bg-white p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
          <dl className="flex flex-wrap gap-x-12 gap-y-4">
            {ACTIVITIES.map((a) => (
              <div key={a}>
                <dt className="flex items-center gap-2 text-sm text-slate-600">
                  <span aria-hidden className={`h-2 w-2 rounded-full ${ACTIVITY_DOT[a]}`} />
                  {ACTIVITY_LABEL[a]}
                </dt>
                <dd className="mt-1 font-headline text-3xl font-semibold tabular-nums text-cb-navy">
                  {activityCounts[a]}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-sm tabular-nums text-slate-500">
            {rows.length} partners · {activeCount} active · {notAcceptedCount} haven&apos;t
            accepted their invite
          </p>
        </div>
        <div
          role="img"
          aria-label={`${activityCounts.sending} sending, ${activityCounts.stale} stale, ${activityCounts.never} never sent`}
          className="mt-5 flex h-2 gap-0.5 overflow-hidden rounded-full bg-slate-100"
        >
          {ACTIVITIES.map((a) =>
            activityCounts[a] > 0 ? (
              <span
                key={a}
                className={ACTIVITY_DOT[a]}
                style={{ width: `${(activityCounts[a] / Math.max(1, rows.length)) * 100}%` }}
              />
            ) : null
          )}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Sending means a deal in the Vault in the last {STALE_DAYS} days
        </p>
      </section>

      <BulkOnboarding
        onInvited={(ids, { withDealDesk }) => {
          const now = new Date().toISOString();
          setRows((prev) =>
            prev.map((r) =>
              ids.includes(r.id)
                ? {
                    ...r,
                    portal_enabled: true,
                    has_login: true,
                    invited_at: now,
                    // A tier-2 send also opened their desk. Without this the row
                    // still reads "referral only" and a second bulk run would
                    // treat them as eligible all over again.
                    deal_desk_enabled: withDealDesk || r.deal_desk_enabled,
                  }
                : r
            )
          );
        }}
      />

      {/* Add new — name + email together, because onboarding needs both and
          splitting them left half-configured partners who couldn't be invited.
          Email stays optional: attribution-only entries (ACG, Linkedin) never
          get a login. */}
      <section
        aria-labelledby="add-partner-heading"
        className="mb-6 rounded-2xl border border-black/5 bg-white p-5 sm:p-6"
      >
        <h2 id="add-partner-heading" className="text-base font-semibold text-cb-navy">
          Add a partner
        </h2>
        <p className="mt-0.5 text-sm text-slate-500">
          Their referral link name is generated for you and can be edited on their row
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={LABEL}>Name</span>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAdd(Boolean(newEmail.trim()))}
              placeholder="Jane Doe"
              autoComplete="off"
              className={INPUT}
            />
          </label>
          <label className="block">
            <span className={LABEL}>
              Email <span className="font-normal text-slate-500">· needed to invite</span>
            </span>
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAdd(Boolean(newEmail.trim()))}
              placeholder="jane@firm.com"
              autoComplete="off"
              className={INPUT}
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleAdd(true)}
            disabled={isPending}
            title="Create, then invite to the vault as Tier 1 (sends referrals)"
            className={BTN_PRIMARY}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
            Add and invite as Tier 1
          </button>
          {/* The same thing, for the partner we already know will submit deals.
              Separate button rather than a checkbox: it is a different KIND of
              partner, it grants client access, and it should read as its own
              decision rather than a modifier on the safe one. */}
          <button
            type="button"
            onClick={() => handleAdd(true, true)}
            disabled={isPending}
            title="Create and invite as Tier 2 (submits deals). They sign a W-9 and add a voided check first"
            className={BTN_SECONDARY}
          >
            <Briefcase className="h-4 w-4" />
            Add and invite as Tier 2
          </button>
          <button
            type="button"
            onClick={() => handleAdd(false)}
            disabled={isPending}
            className={BTN_GHOST}
          >
            <Plus className="h-4 w-4" />
            Add without inviting
          </button>
        </div>
      </section>

      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 rounded-lg border border-cb-mint/40 bg-cb-mint/10 px-3.5 py-2.5 text-sm text-cb-emerald800">
          {notice}
        </p>
      )}

      {/* Toolbar */}
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
        <div className="relative lg:w-64">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
          />
          {/* autoComplete off: Chrome used to autofill this box invisibly and
              the list read "No partners found" with 144 partners loaded. */}
          <input
            type="search"
            name="partner-search"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, link, email or firm"
            aria-label="Search partners"
            className={`${INPUT} pl-9`}
          />
        </div>

        <div
          role="group"
          aria-label="Activity"
          className="inline-flex w-fit rounded-lg border border-black/10 bg-white p-0.5"
        >
          {(
            [
              ["all", "All", "Every partner"],
              ["sending", "Sending", `Sent a deal in the last ${STALE_DAYS} days`],
              ["stale", "Stale", `Sent deals before, nothing in ${STALE_DAYS}+ days`],
              ["never", "Never sent", "No deal in the Vault yet"],
            ] as [Filter, string, string][]
          ).map(([key, label, hint]) => (
            <button
              key={key}
              type="button"
              title={hint}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${FOCUS} ${
                filter === key ? "bg-cb-navy text-white" : "text-slate-600 hover:text-cb-navy"
              }`}
            >
              {label}
              {key !== "all" && (
                <span className="ml-1.5 tabular-nums opacity-70">
                  {activityCounts[key as Activity]}
                </span>
              )}
            </button>
          ))}
        </div>

        <select
          aria-label="More filters"
          value={isMoreFilter ? filter : ""}
          onChange={(e) => setFilter((e.target.value || "all") as Filter)}
          className={`${INPUT} lg:w-52 ${isMoreFilter ? "border-cb-navy" : ""}`}
        >
          <option value="">More filters</option>
          {MORE_FILTERS.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>

        <select
          aria-label="Sort"
          value={sortByLastDeal ? "quiet" : "name"}
          onChange={(e) => setSortByLastDeal(e.target.value === "quiet")}
          className={`${INPUT} lg:w-auto`}
        >
          <option value="name">Name A–Z</option>
          <option value="quiet">Quietest first</option>
        </select>

        <div className="flex gap-1 lg:ml-auto">
          <button
            type="button"
            onClick={() => downloadPartnersCsv(filtered)}
            disabled={filtered.length === 0}
            className={BTN_GHOST}
          >
            <Download className="h-4 w-4" />
            CSV
          </button>
          <button
            type="button"
            onClick={async () => {
              setExportingPdf(true);
              setError(null);
              try {
                const scope =
                  filtered.length === rows.length
                    ? `all ${rows.length} partners`
                    : `${filtered.length} of ${rows.length} partners (current filter)`;
                await downloadPartnersPdf(filtered, scope);
              } catch (err) {
                console.error("[referral-partners] PDF export failed:", err);
                setError("Couldn't generate the PDF. Try again");
              } finally {
                setExportingPdf(false);
              }
            }}
            disabled={filtered.length === 0 || exportingPdf}
            title="Call sheet grouped by sending / stale / never sent, using the current search and filter"
            className={BTN_GHOST}
          >
            {exportingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Call sheet PDF
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-black/5 bg-white">
        <div className="hidden items-center gap-4 border-b border-black/5 bg-cb-cream px-4 py-2.5 text-xs font-medium text-slate-500 lg:flex">
          <span className="flex-1 pl-11">Partner</span>
          <span className="w-20 text-right">Referred</span>
          <span className="w-16 text-right">Funded</span>
          <span className="w-28">Last deal</span>
          <span className="w-32">Commission</span>
          <span className="w-28">Account</span>
          <span className="w-40">
            <span className="sr-only">Actions</span>
          </span>
        </div>

        <ul className="divide-y divide-black/5">
          {visible.map((r) => {
            const expanded = expandedId === r.id;
            const activity = activityOf(r);
            return (
              <li key={r.id} className={expanded ? "bg-cb-cream/50" : undefined}>
                <div className="flex items-center gap-4 px-4 py-3">
                  {editingId === r.id ? (
                    <div className="flex flex-1 items-center gap-2">
                      <input
                        autoFocus
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && handleRename(r.id)}
                        aria-label="Partner name"
                        className={`${INPUT} max-w-md`}
                      />
                      <button
                        onClick={() => handleRename(r.id)}
                        disabled={isPending}
                        className={ICON_BTN}
                        aria-label="Save name"
                        title="Save"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => {
                          setEditingId(null);
                          setEditingName("");
                        }}
                        className={ICON_BTN}
                        aria-label="Cancel rename"
                        title="Cancel"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => setExpandedId(expanded ? null : r.id)}
                        aria-expanded={expanded}
                        className={`flex min-w-0 flex-1 items-center gap-3 rounded-md text-left ${FOCUS}`}
                      >
                        <ChevronDown
                          aria-hidden
                          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${expanded ? "rotate-180" : ""}`}
                        />
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${ACTIVITY_DOT[activity]}`}
                          title={ACTIVITY_LABEL[activity]}
                        />
                        <span className="sr-only">{ACTIVITY_LABEL[activity]}:</span>
                        <span className="min-w-0">
                          <span
                            className={`block truncate text-sm font-medium ${
                              r.active ? "text-cb-navy" : "text-slate-400 line-through"
                            }`}
                          >
                            {r.name}
                            {r.company && (
                              <span className="ml-2 font-normal text-slate-500">{r.company}</span>
                            )}
                          </span>
                          <span className="block truncate text-xs text-slate-500">
                            {r.slug ? (
                              <span className="font-mono">{r.slug}</span>
                            ) : (
                              <span className="text-amber-700">No referral link</span>
                            )}
                            <span className="tabular-nums lg:hidden">
                              {" · "}
                              {r.referral_count} referred · {r.funded_count} funded
                            </span>
                          </span>
                        </span>
                      </button>

                      <span className="hidden w-20 text-right text-sm tabular-nums text-cb-navy lg:block">
                        {r.referral_count}
                      </span>
                      <span
                        className={`hidden w-16 text-right text-sm tabular-nums lg:block ${
                          r.funded_count > 0 ? "font-medium text-cb-emerald700" : "text-slate-400"
                        }`}
                      >
                        {r.funded_count}
                      </span>
                      <span
                        className={`hidden w-28 text-sm tabular-nums lg:block ${
                          r.last_deal_at ? "text-slate-600" : "text-slate-400"
                        }`}
                      >
                        {r.last_deal_at ? fmtDate(r.last_deal_at) : "None"}
                      </span>
                      <span
                        className={`hidden w-32 truncate text-sm lg:block ${
                          r.commission_type ? "text-slate-600" : "text-slate-400"
                        }`}
                      >
                        {commissionLabel(r)}
                      </span>
                      {/* Invited ≠ activated: the partner only counts as onboarded
                          once they've set a password. One "Portal" label for both
                          hides the partners who never opened the email. */}
                      <span className="hidden w-28 text-sm lg:block">
                        {!r.portal_enabled ? (
                          <span className="text-slate-400">No portal</span>
                        ) : r.password_set_at ? (
                          <span className="text-cb-navy">
                            {r.deal_desk_enabled ? "Tier 2" : "Tier 1"}
                          </span>
                        ) : (
                          <span className="text-amber-700" title="Invited, hasn't set a password yet">
                            Invite pending
                          </span>
                        )}
                      </span>

                      <div className="flex w-40 shrink-0 items-center justify-end gap-1">
                        {/* Delete confirm takes over the whole action cluster.
                            Showing it inline beats a browser confirm(): the partner's
                            name stays on screen next to the button you're about to
                            press, so you can see you're deleting the right row. */}
                        {confirmingDeleteId === r.id ? (
                          <>
                            <span className="mr-1 text-xs font-medium text-red-700">Delete?</span>
                            <button
                              onClick={() => handleDelete(r)}
                              disabled={isPending}
                              className={`${BTN} bg-red-600 px-2.5 py-1 text-white hover:bg-red-700`}
                            >
                              {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              Yes
                            </button>
                            <button
                              onClick={() => setConfirmingDeleteId(null)}
                              className={`${BTN_GHOST} px-2.5 py-1`}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            {r.slug && (
                              <button
                                onClick={() => copyLink(r)}
                                className={ICON_BTN}
                                title="Copy referral link"
                                aria-label={`Copy referral link for ${r.name}`}
                              >
                                {copiedId === r.id ? (
                                  <Check className="h-4 w-4 text-cb-emerald700" />
                                ) : (
                                  <Copy className="h-4 w-4" />
                                )}
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setEditingId(r.id);
                                setEditingName(r.name);
                              }}
                              className={ICON_BTN}
                              title="Rename"
                              aria-label={`Rename ${r.name}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              onClick={() => handleToggle(r.id, !r.active)}
                              disabled={isPending}
                              className={ICON_BTN}
                              title={r.active ? "Deactivate" : "Activate"}
                              aria-label={`${r.active ? "Deactivate" : "Activate"} ${r.name}`}
                            >
                              {r.active ? (
                                <Power className="h-4 w-4" />
                              ) : (
                                <Power className="h-4 w-4 text-cb-emerald700" />
                              )}
                            </button>
                            <button
                              onClick={() => setConfirmingDeleteId(r.id)}
                              disabled={isPending}
                              className={`${ICON_BTN} hover:bg-red-50 hover:text-red-700`}
                              title="Delete permanently"
                              aria-label={`Delete ${r.name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {expanded && (
                  <PartnerDetail
                    row={r}
                    marketingUrl={marketingUrl}
                    isPending={isPending}
                    onSaved={(patch) => patchRow(r.id, patch)}
                    onError={setError}
                    onNotice={setNotice}
                    onInvite={() => handleInvite(r)}
                    onInviteWithDealDesk={() => handleInvite(r, true)}
                    onRevoke={() => handleRevoke(r.id)}
                    onDealDesk={(enabled) => handleDealDesk(r, enabled)}
                    startTransition={startTransition}
                  />
                )}
              </li>
            );
          })}
          {filtered.length === 0 && (
            <li className="px-4 py-12 text-center">
              <p className="text-sm text-slate-600">No partners match this search or filter</p>
              {(q || filter !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                  className={`${BTN_SECONDARY} mt-3`}
                >
                  Clear search and filters
                </button>
              )}
            </li>
          )}
        </ul>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {filtered.length > 0 && (
          <p className="text-sm tabular-nums text-slate-500">
            {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, filtered.length)} of {filtered.length}
            {filtered.length !== rows.length && " matching"}
          </p>
        )}
        {pageCount > 1 && <Pager page={safePage} pageCount={pageCount} onGo={goToPage} />}
      </div>
    </div>
  );
}

/**
 * Expanded editor for one partner. Kept in this file rather than split out —
 * it shares every piece of the list's state and would need all of it passed
 * back down anyway.
 */
function PartnerDetail({
  row,
  marketingUrl,
  isPending,
  onSaved,
  onError,
  onNotice,
  onInvite,
  onInviteWithDealDesk,
  onRevoke,
  onDealDesk,
  startTransition,
}: {
  row: PartnerRow;
  marketingUrl: string;
  isPending: boolean;
  onSaved: (patch: Partial<PartnerRow>) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
  onInvite: () => void;
  onInviteWithDealDesk: () => void;
  onRevoke: () => void;
  onDealDesk: (enabled: boolean) => void;
  startTransition: (cb: () => void) => void;
}) {
  const [slug, setSlug] = useState(row.slug ?? "");
  const [email, setEmail] = useState(row.email ?? "");
  const [phone, setPhone] = useState(row.phone ?? "");
  const [company, setCompany] = useState(row.company ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [commissionType, setCommissionType] = useState<"" | "percent" | "flat">(
    row.commission_type ?? ""
  );
  const [commissionValue, setCommissionValue] = useState(
    row.commission_value === null ? "" : String(row.commission_value)
  );

  function save() {
    onError(null);
    onNotice(null);
    startTransition(async () => {
      const res = await updateReferralPartnerProfile(row.id, {
        slug: slug.trim() || null,
        email: email.trim() || null,
        phone: phone.trim() || null,
        company: company.trim() || null,
        notes: notes.trim() || null,
        commission_type: commissionType || null,
        commission_value:
          commissionValue.trim() === "" ? null : Number(commissionValue),
      });
      if (!res.success) {
        onError(res.error || "Could not save");
        return;
      }
      onSaved({
        slug: (res.slug ?? slug.trim()) || null,
        email: email.trim() || null,
        phone: phone.trim() || null,
        company: company.trim() || null,
        notes: notes.trim() || null,
        commission_type: commissionType || null,
        commission_value:
          commissionValue.trim() === "" ? null : Number(commissionValue),
      });
      onNotice("Saved");
    });
  }

  const liveLink = row.slug ? referralUrl(marketingUrl, row.slug) : null;

  return (
    <div className="border-t border-black/5 px-4 py-5 lg:pl-[60px]">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Link name (URL token)">
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="Jane_Doe"
            className={`${INPUT} font-mono`}
          />
          {liveLink && (
            <p className="mt-1.5 break-all font-mono text-xs text-slate-500">{liveLink}</p>
          )}
        </Field>

        <Field label="Email (required to invite)">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="jane@firm.com"
            className={INPUT}
          />
        </Field>

        <Field label="Phone">
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className={INPUT}
          />
        </Field>

        <Field label="Firm">
          <input
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            className={INPUT}
          />
        </Field>

        <Field label="Commission · internal, never shown to the partner">
          <div className="grid grid-cols-[10rem_1fr] gap-2">
            <select
              value={commissionType}
              onChange={(e) =>
                setCommissionType(e.target.value as "" | "percent" | "flat")
              }
              className={INPUT}
            >
              <option value="">Not set</option>
              <option value="percent">% of funded</option>
              <option value="flat">Flat $</option>
            </select>
            <input
              type="number"
              min="0"
              step="0.01"
              value={commissionValue}
              onChange={(e) => setCommissionValue(e.target.value)}
              disabled={!commissionType}
              placeholder={commissionType === "flat" ? "500" : "5"}
              className={INPUT}
            />
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Applies to deals funded from now on. Existing ledger rows keep the
            rate they were booked at.
          </p>
        </Field>

        <Field label="Notes">
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className={INPUT}
          />
        </Field>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button
          onClick={save}
          disabled={isPending}
          className={BTN_PRIMARY}
        >
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          Save
        </button>

        {row.portal_enabled ? (
          <>
            <button
              onClick={onInvite}
              disabled={isPending || !row.email}
              className={BTN_SECONDARY}
              title="Send the sign-in link again"
            >
              <Mail className="h-4 w-4" />
              Re-send link
            </button>
            <button
              onClick={onRevoke}
              disabled={isPending}
              className={BTN_DANGER_GHOST}
            >
              <PauseCircle className="h-4 w-4" />
              Pause access
            </button>
          </>
        ) : (
          <>
            <button
              onClick={onInvite}
              disabled={isPending || !row.email}
              className={BTN_SECONDARY}
              title={row.email ? "Invite to the vault as Tier 1 (sends referrals)" : "Add an email first"}
            >
              <Mail className="h-4 w-4" />
              Invite as Tier 1
            </button>
            {/* Skips the invite → toggle two-step for a partner we already know
                will be submitting files. Same provisioning, one click earlier. */}
            <button
              onClick={onInviteWithDealDesk}
              disabled={isPending || !row.email}
              className={BTN_SECONDARY}
              title={
                row.email
                  ? "Invite to the vault as Tier 2 (submits deals). They sign a W-9 and add a voided check first"
                  : "Add an email first"
              }
            >
              <Briefcase className="h-4 w-4" />
              Invite as Tier 2
            </button>
          </>
        )}

        {!row.slug && (
          <span className="inline-flex items-center gap-1.5 text-xs text-amber-700">
            <Link2Off className="h-3.5 w-3.5" />
            No link, so referrals can only be attributed by hand
          </span>
        )}

      </div>

      {/* Deal desk — a separate decision from portal access, and a bigger one.
          Portal access shows a partner their own referrals, read-only. The deal
          desk makes them an advisor on the files they create: client creation,
          documents, approvals, pipeline, underwriting submission. Kept visually
          apart from the Save/Invite row so it can't be flipped by muscle memory. */}
      <div className="mt-6 rounded-xl border border-black/5 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-[240px] flex-1">
            <div className="flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-slate-500" />
              <span className="text-sm font-semibold text-cb-navy">Tier 2 · submits deals</span>
              {row.deal_desk_enabled && (
                <span className="text-xs font-medium text-cb-emerald700">
                  On
                </span>
              )}
            </div>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              {row.deal_desk_enabled
                ? "This partner creates and works their own deals in the portal: documents, approvals, pipeline and underwriting submission. They still earn their referral commission on every file they open."
                : "Let this partner create and work their own deals in the portal, the same way an advisor does. They only ever see files they own or follow."}
            </p>
            {!row.portal_enabled && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-amber-700">
                <Link2Off className="h-3.5 w-3.5" />
                Invite them as Tier 1 first, then move them up to Tier 2
              </p>
            )}
          </div>

          <button
            onClick={() => onDealDesk(!row.deal_desk_enabled)}
            disabled={isPending || !row.portal_enabled}
            className={
              row.deal_desk_enabled
                ? BTN_DANGER_GHOST
                : BTN_SECONDARY
            }
            title={
              row.portal_enabled
                ? undefined
                : "Invite this partner as Tier 1 before moving them to Tier 2"
            }
          >
            {isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Briefcase className="h-4 w-4" />
            )}
            {row.deal_desk_enabled ? "Move back to Tier 1" : "Move up to Tier 2"}
          </button>
        </div>

        {/* Compliance. Only meaningful once the desk is on — a referrals-only
            partner has no paperwork to do. */}
        {row.deal_desk_enabled && (
          <PartnerCompliance row={row} />
        )}
      </div>

      {row.invited_at && (
        <p className="mt-4 text-xs tabular-nums text-slate-500">
          {`Invited ${new Date(row.invited_at).toLocaleDateString()}`}
          {" · "}
          {row.password_set_at ? (
            <>
              {`Password set ${new Date(row.password_set_at).toLocaleDateString()}`}
              {row.last_login_at &&
                ` · Last seen ${new Date(row.last_login_at).toLocaleDateString()}`}
            </>
          ) : (
            <span className="text-amber-700">
              Hasn&apos;t opened the invite yet. Re-send if it&apos;s been a while
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={LABEL}>
        {label}
      </span>
      {children}
    </label>
  );
}

/**
 * Page navigation for the partner list.
 *
 * Renders every page number when there are few enough, and a windowed
 * first…current±1…last when there aren't. Jumping straight to the last page
 * matters here: the list is alphabetical, so "the partners I just added" are
 * usually nowhere near the front.
 */
function Pager({
  page,
  pageCount,
  onGo,
}: {
  page: number;
  pageCount: number;
  onGo: (n: number) => void;
}) {
  // Build the visible page tokens: numbers, with `null` standing for a gap.
  const tokens: (number | null)[] = [];
  if (pageCount <= 7) {
    for (let i = 1; i <= pageCount; i++) tokens.push(i);
  } else {
    const push = (n: number) => {
      if (!tokens.includes(n)) tokens.push(n);
    };
    push(1);
    if (page > 3) tokens.push(null);
    for (let i = Math.max(2, page - 1); i <= Math.min(pageCount - 1, page + 1); i++) push(i);
    if (page < pageCount - 2) tokens.push(null);
    push(pageCount);
  }

  const arrow =
    `inline-flex h-8 w-8 items-center justify-center rounded-lg border border-black/10 bg-white text-slate-500 transition-colors hover:bg-slate-50 hover:text-cb-navy disabled:opacity-40 disabled:hover:bg-white ${FOCUS}`;

  return (
    <nav
      aria-label="Referral partner pages"
      className="flex items-center gap-1"
    >
      <button
        onClick={() => onGo(page - 1)}
        disabled={page === 1}
        aria-label="Previous page"
        className={arrow}
      >
        <ChevronLeft className="h-4 w-4" />
      </button>

      {tokens.map((t, i) =>
        t === null ? (
          <span key={`gap-${i}`} className="px-1 text-slate-300 select-none">
            …
          </span>
        ) : (
          <button
            key={t}
            onClick={() => onGo(t)}
            aria-current={t === page ? "page" : undefined}
            className={
              t === page
                ? `h-8 min-w-8 rounded-lg bg-cb-navy px-2.5 text-sm font-medium tabular-nums text-white ${FOCUS}`
                : `h-8 min-w-8 rounded-lg px-2.5 text-sm tabular-nums text-slate-600 transition-colors hover:bg-black/5 hover:text-cb-navy ${FOCUS}`
            }
          >
            {t}
          </button>
        )
      )}

      <button
        onClick={() => onGo(page + 1)}
        disabled={page === pageCount}
        aria-label="Next page"
        className={arrow}
      >
        <ChevronRight className="h-4 w-4" />
      </button>
    </nav>
  );
}

/**
 * Deal-desk compliance at a glance: W-9 signed, voided check on file, and
 * whether the gate is open.
 *
 * The links are fetched on click, never rendered into the page. Both documents
 * live in the private `vault` bucket and are reached by a 10-minute signed URL;
 * baking one into server HTML would put a working credential into something
 * that gets cached and screenshotted.
 */
function PartnerCompliance({ row }: { row: PartnerRow }) {
  const [links, setLinks] = useState<{
    w9_url?: string | null;
    voided_check_url?: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  // Opens in the app's own previewer rather than a new tab: the signed URL is a
  // ten-minute credential to a W-9 (SSN/EIN) or a voided check (routing +
  // account number), and a tab of its own leaves it in browser history.
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(null);

  const w9Done = !!row.w9_signed_at;
  const checkDone = !!row.voided_check_uploaded_at;
  // Grandfathered partners (migration 20260825) are complete with neither
  // document — they had the desk before the gate existed, and saying "complete"
  // where there is nothing to open is what tells an admin to go chase it.
  const grandfathered = !!row.onboarding_completed_at && !w9Done && !checkDone;

  async function fetchLinks() {
    setLoading(true);
    try {
      const res = await getPartnerComplianceLinks(row.id);
      if (res.success) setLinks({ w9_url: res.w9_url, voided_check_url: res.voided_check_url });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-4 border-t border-black/5 pt-4">
      <div className="flex items-center gap-2">
        <FileCheck2 className="h-4 w-4 text-slate-400" />
        <span className="text-sm font-medium text-cb-navy">
          Compliance
        </span>
        {row.onboarding_completed_at ? (
          <span className="text-xs font-medium text-cb-emerald700">
            {grandfathered ? "Grandfathered" : "Complete"}
          </span>
        ) : (
          <span className="text-xs font-medium text-amber-700">
            Awaiting paperwork
          </span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm tabular-nums text-slate-600">
        <span className={w9Done ? "text-cb-navy" : "text-slate-500"}>
          {w9Done
            ? `W-9 signed ${new Date(row.w9_signed_at as string).toLocaleDateString()}`
            : "W-9 not signed"}
        </span>
        <span className={checkDone ? "text-cb-navy" : "text-slate-500"}>
          {checkDone
            ? `Voided check ${new Date(row.voided_check_uploaded_at as string).toLocaleDateString()}`
            : "No voided check"}
        </span>
      </div>

      {(w9Done || checkDone) &&
        (links ? (
          <div className="mt-2 flex flex-wrap gap-4 text-sm font-medium">
            {links.w9_url ? (
              <button
                type="button"
                onClick={() => setPreview({ name: `W-9 — ${row.name}.pdf`, url: links.w9_url as string })}
                className="text-cb-navy underline decoration-black/20 underline-offset-4 hover:decoration-cb-navy"
              >
                Open W-9
              </button>
            ) : (
              w9Done && <span className="text-slate-400">W-9 file missing</span>
            )}
            {links.voided_check_url ? (
              <button
                type="button"
                onClick={() =>
                  setPreview({
                    name: row.voided_check_filename || "Voided check",
                    url: links.voided_check_url as string,
                  })
                }
                className="text-cb-navy underline decoration-black/20 underline-offset-4 hover:decoration-cb-navy"
              >
                Open voided check
              </button>
            ) : (
              checkDone && <span className="text-slate-400">Check file missing</span>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={fetchLinks}
            disabled={loading}
            className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-cb-navy underline decoration-black/20 underline-offset-4 hover:decoration-cb-navy disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            View documents
          </button>
        ))}

      {grandfathered && (
        <p className="mt-2 text-xs text-amber-700">
          Was on Tier 2 before the paperwork gate existed. Chase the W-9 and voided
          check by hand.
        </p>
      )}

      <FilePreviewModal
        isOpen={!!preview}
        onClose={() => setPreview(null)}
        name={preview?.name ?? ""}
        url={preview?.url ?? null}
      />
    </div>
  );
}
