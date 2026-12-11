// src/app/underwriting/dashboard/page.tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Search,
  Loader2,
  AlertCircle,
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
} from "lucide-react";
import clsx from "clsx";
import { loadUwQueue } from "./actions";
import type { GroupCriteria, GroupableLead, LeadBucket } from "@/lib/lead-groups";
import { resolveGroupMembers } from "@/lib/lead-groups";
import { GroupChipRail, useLeadGroups } from "./_components/group-chip-rail";
import { ReadyCard } from "./_components/ready-card";
import { LeadTable } from "./_components/client-row";
import { sortLeads, type SortDir, type SortKey } from "./_components/lead-display";

enum ComponentState {
  LOADING = "LOADING",
  ERROR = "ERROR",
  SUCCESS = "SUCCESS",
}

// Dot colours match LoanPipelineBadge: amber = someone must act, mint = money moved.
const BUCKET_META: { key: LeadBucket; label: string; dot: string }[] = [
  { key: "ready", label: "Ready for review", dot: "bg-amber-500" },
  { key: "active", label: "Vaults", dot: "bg-cb-navy" },
  { key: "funded", label: "Funded", dot: "bg-cb-mint" },
  { key: "declined", label: "Declined", dot: "bg-red-500" },
];

export default function UnderwritingDashboardPage() {
  const router = useRouter();
  const pathname = usePathname();

  const [component_state, set_component_state] = useState<ComponentState>(ComponentState.LOADING);
  const [leads, set_leads] = useState<GroupableLead[]>([]);
  const [advisors, set_advisors] = useState<{ id: string; name: string }[]>([]);
  const [error_message, set_error_message] = useState<string>("");
  const [search_query, set_search_query] = useState<string>("");

  // Tab and group are mutually exclusive: a group spans all four buckets, so
  // selecting one clears the tab and vice versa. Keeping both active would mean
  // the same chip showing four different counts depending on a tab the user may
  // not be looking at.
  const [active_tab, set_active_tab] = useState<LeadBucket>("ready");
  const [active_group_id, set_active_group_id] = useState<string | null>(null);

  const [sort_key, set_sort_key] = useState<SortKey>("age");
  const [sort_dir, set_sort_dir] = useState<SortDir>("desc");

  const groupState = useLeadGroups(true);

  useEffect(() => {
    void fetch_data();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byBucket = useMemo(() => {
    const map: Record<LeadBucket, GroupableLead[]> = { ready: [], active: [], funded: [], declined: [] };
    for (const lead of leads) map[lead.bucket].push(lead);
    return map;
  }, [leads]);

  const activeGroup = useMemo(
    () => groupState.groups.find(g => g.id === active_group_id) ?? null,
    [groupState.groups, active_group_id]
  );

  /** The rows on screen: group members if a chip is active, else the tab. */
  const visible = useMemo(() => {
    const base = activeGroup
      ? resolveGroupMembers(leads, activeGroup.criteria, activeGroup.members)
      : byBucket[active_tab];

    const q = search_query.trim().toLowerCase();
    const searched = q
      ? base.filter(l =>
          [l.company_name, l.business_names, l.client_name, l.client_email, l.advisor_name]
            .join(" ")
            .toLowerCase()
            .includes(q)
        )
      : base;

    return sortLeads(searched, sort_key, sort_dir);
  }, [activeGroup, leads, byBucket, active_tab, search_query, sort_key, sort_dir]);

  /**
   * `+ New group` opens pre-filled with what the underwriter is already looking
   * at. The moment someone wants to save a filter is the moment they just built
   * one by hand.
   */
  function seedCriteria(): GroupCriteria {
    const seed: GroupCriteria = {};
    if (!activeGroup) seed.buckets = [active_tab];
    const q = search_query.trim();
    if (q) seed.search = q;
    return seed;
  }

  function handleSort(key: SortKey) {
    if (key === sort_key) {
      set_sort_dir(d => (d === "asc" ? "desc" : "asc"));
    } else {
      set_sort_key(key);
      set_sort_dir(key === "company" ? "asc" : "desc");
    }
  }

  const ageOrderLabel =
    sort_key !== "age" ? "Sort by age" : sort_dir === "desc" ? "Oldest first" : "Newest first";

  function toggleAgeOrder() {
    if (sort_key !== "age") {
      set_sort_key("age");
      set_sort_dir("desc");
    } else {
      set_sort_dir(d => (d === "desc" ? "asc" : "desc"));
    }
  }

  const detailBase = pathname.startsWith("/admin")
    ? "/admin/clients/"
    : "/underwriting/dashboard/clients/";
  const hrefFor = (lead: GroupableLead) => detailBase + lead.id;

  async function fetch_data() {
    set_component_state(ComponentState.LOADING);
    const res = await loadUwQueue().catch((err: unknown) => ({
      ok: false as const,
      error: err instanceof Error ? err.message : "Failed to load review data.",
    }));
    if (!res.ok) {
      set_error_message(res.error);
      set_component_state(ComponentState.ERROR);
      return;
    }
    set_leads(res.queue.leads);
    set_advisors(res.queue.advisors);
    set_component_state(ComponentState.SUCCESS);
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-cb-navy">Review queue</h1>
        <p className="mt-1 text-sm text-slate-600">
          Files submitted to underwriting, and every vault you can look up
        </p>
      </header>

      {/* The bucket tiles ARE the tabs — one control instead of the same four
          counts shown twice. No tile is selected while a group chip is. */}
      <div role="tablist" aria-label="Queue buckets" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {BUCKET_META.map(meta => {
          const selected = !active_group_id && active_tab === meta.key;
          return (
            <button
              key={meta.key}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => {
                set_active_tab(meta.key);
                set_active_group_id(null);
              }}
              className={clsx(
                "rounded-xl border bg-white px-4 py-3 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-navy",
                selected ? "border-cb-navy ring-1 ring-cb-navy" : "border-slate-200 hover:border-slate-300"
              )}
            >
              <span className="flex items-center gap-2 text-sm text-slate-600">
                <span className={clsx("h-2 w-2 rounded-full", meta.dot)} aria-hidden />
                {meta.label}
              </span>
              <span className="mt-1 block text-2xl font-semibold tabular-nums text-cb-navy">
                {byBucket[meta.key].length}
              </span>
            </button>
          );
        })}
      </div>

      {/* Sort + search */}
      <div className="flex justify-end">
        <div className="flex w-full items-center gap-2 lg:max-w-md">
          {/* Ready renders cards, which have no column headers to click, so age
              order needs its own control. age desc = oldest file first. */}
          <Button
            type="button"
            variant="outline"
            onClick={toggleAgeOrder}
            title="Sort by file age"
            className="h-10 shrink-0 gap-1.5 rounded-lg border-slate-200 bg-white px-3 text-sm font-medium text-slate-700"
          >
            {sort_key === "age" && sort_dir === "asc" ? (
              <ArrowUpNarrowWide className="h-4 w-4" aria-hidden />
            ) : (
              <ArrowDownNarrowWide className="h-4 w-4" aria-hidden />
            )}
            {ageOrderLabel}
          </Button>
          <div className="relative w-full">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <Input
              type="search"
              placeholder="Search"
              value={search_query}
              onChange={e => set_search_query(e.target.value)}
              aria-label="Search by name, company or advisor"
              className="h-10 rounded-lg border-slate-200 bg-white pl-9 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Saved groups. Renders nothing at all until its migration is applied. */}
      <GroupChipRail
        leads={leads}
        activeGroupId={active_group_id}
        onSelect={set_active_group_id}
        groups={groupState.groups}
        setGroups={groupState.setGroups}
        currentUserId={groupState.currentUserId}
        unavailable={groupState.unavailable}
        loading={groupState.loading}
        reload={groupState.reload}
        seedCriteria={seedCriteria}
        advisorOptions={advisors}
      />

      {render_content()}
    </div>
  );

  function render_content() {
    if (component_state === ComponentState.LOADING) {
      return (
        <div className="flex flex-col items-center justify-center gap-3 py-24">
          <Loader2 className="h-6 w-6 animate-spin text-slate-400" aria-hidden />
          <p className="text-sm text-slate-500">Loading the queue</p>
        </div>
      );
    }

    if (component_state === ComponentState.ERROR) {
      return (
        <div className="mx-auto max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-6 w-6 text-red-500" aria-hidden />
          <h3 className="text-base font-semibold text-cb-navy">The queue didn’t load</h3>
          <p className="mb-5 mt-1 text-sm text-slate-600">{error_message}</p>
          <Button onClick={fetch_data} className="bg-cb-navy text-white hover:bg-cb-navy/90">
            Retry
          </Button>
        </div>
      );
    }

    if (visible.length === 0) {
      return (
        <div className="mx-auto max-w-xl rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <h3 className="text-base font-semibold text-cb-navy">No files here</h3>
          <p className="mt-1 text-sm text-slate-600">
            {activeGroup
              ? "No files match this group yet. Adjust its rules, or add files from the list."
              : "Try another search, or switch tabs"}
          </p>
        </div>
      );
    }

    // Ready is the bucket underwriters act on rather than look up, so it keeps
    // cards. Everything else is a lookup surface and reads far better as rows.
    const asCards = !activeGroup && active_tab === "ready";

    if (asCards) {
      return (
        <div className="grid gap-4 pb-16 md:grid-cols-2">
          {visible.map(lead => (
            <ReadyCard
              key={lead.id}
              lead={lead}
              href={hrefFor(lead)}
              onOpen={router.push}
              groups={groupState.groups}
              currentUserId={groupState.currentUserId}
              onMembershipChange={groupState.patchMembership}
            />
          ))}
        </div>
      );
    }

    return (
      <div className="pb-16">
        <LeadTable
          leads={visible}
          hrefFor={hrefFor}
          onOpen={router.push}
          sortKey={sort_key}
          sortDir={sort_dir}
          onSort={handleSort}
          groups={groupState.groups}
          currentUserId={groupState.currentUserId}
          onMembershipChange={groupState.patchMembership}
        />
      </div>
    );
  }
}
