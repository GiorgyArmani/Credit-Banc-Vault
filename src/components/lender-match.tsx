"use client";

import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useSearchParams, usePathname } from "next/navigation";
import Link from "next/link";
import type { DealSummary } from "./bank-analysis";
import { LOAN_TYPES } from "@/data/loan-types";
import { NaicsCombobox } from "@/components/ui/naics-combobox";
import { createClient } from "@/lib/supabase/client";
import {
  buildPriorOutcomes,
  describeOutcome,
  type LenderAssignmentRow,
  type PriorOutcome,
} from "@/lib/lender-history";
import { notifyAdminsOfLenderMatchSaved } from "@/app/actions/lender-match-notifications";
import { toast } from "@/lib/toast";
import { useConnectedLenders } from "@/components/lender-api/use-connected-lenders";
import { compareLenderMatches, connectedLender } from "@/lib/lender-api/connected";
import {
  DEFAULT_DEAL,
  MATCH_CLIENT_SELECT,
  fmt$,
  loadBusinessDeal,
  matchLender,
  scopeToBusiness,
  type BusinessRow,
  type ClientOption,
  type Lender,
  type MatchResult,
} from "@/lib/lender-matching";

// ─── Types ────────────────────────────────────────────────────────────────────


type LenderDecision = "approved" | "rejected" | null;
// New, simpler model: UW selects which matched lenders to take forward, and
// those land CLEARED FOR SUBMISSION — no admin sign-off in between. Admins are
// notified (Slack + email + in-app) and can still veto a lender by flipping
// admin_review to 'rejected' on the unified client view.
// "decisions" map below now only stores 'approved' | null — rejected is gone.


// ─── Specialty normalization ──────────────────────────────────────────────────
// Lender rows carry free-text specialties that drift ("SBA" vs "SBA Loan",
// "LOC" vs "Line of Credit"). We collapse them to a stable key so the program
// tabs don't show duplicates and the client's proposed loan type can be matched
// against whatever spelling the data happens to use.
const SPECIALTY_KEY_ALIASES: Record<string, string> = {
  loc: "lineofcredit",
  lineofcredit: "lineofcredit",
  sba: "sba",
  sbaloan: "sba",
};

// Untagged programs reach us two ways: specialty NULL (rows predating the
// program-tag system) and specialty "" (blank saves). `??` only catches the
// first, which left blank-string rows keyed to "" — a nameless tab in the
// program filter. Normalize both, plus whitespace, into the Unknown bucket.
function specialtyKey(raw: string | null | undefined): string {
  const base = (raw?.trim() || "Unknown")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/loan$/, "");
  return SPECIALTY_KEY_ALIASES[base] ?? base;
}

// Canonical display label for a specialty key, preferring the app's own loan-type
// taxonomy when one maps to the same key (so a "SBA" row still shows "SBA Loan").
const LOAN_TYPE_BY_KEY = new Map(LOAN_TYPES.map((t) => [specialtyKey(t), t]));


// ─── Lender visibility gate ───────────────────────────────────────────────────
// Only counts a field as "overlapping" when the lender has a real non-zero
// guideline value AND the deal also has real data for that same field.
// Lenders need at least 3 overlapping fields to appear in results.

function countOverlap(lender: Lender, deal: DealSummary): number {
  let n = 0;
  // Core three — must have a positive value on the lender side
  if ((lender.min_fico ?? 0) > 0 && deal.fico > 0) n++;
  if ((lender.time_in_business_months ?? 0) > 0 && deal.tibMonths > 0) n++;
  if ((lender.avg_monthly_revenue ?? 0) > 0 && deal.avgRevenue > 0) n++;
  // Secondary — lender must have a positive/real limit, not null or zero
  if ((lender.negative_days ?? -1) >= 0 && deal.totalNegDays >= 0) n++;
  if ((lender.monthly_deposits ?? 0) > 0 && deal.avgMonthlyDeposits > 0) n++;
  if ((lender.number_of_positions ?? -1) > 0 && deal.numOpenPositions >= 0) n++;
  if ((lender.avg_daily_balance ?? 0) > 0 && deal.avgDailyBalance > 0) n++;
  if (
    (typeof lender.min_funding === "number" && lender.min_funding > 0) ||
    (typeof lender.max_funding === "number" && lender.max_funding > 0)
  ) {
    if (deal.capitalRequested > 0) n++;
  }
  return n;
}

// A lender's guidelines are "viable" (worth matching against) once the row
// carries at least ONE real underwriting threshold — not all of them. The old
// rule required min_fico AND time-in-business AND monthly revenue together,
// which permanently flagged equipment/collateral lenders (4HF, titled-vehicle,
// deferred programs) as "incomplete": they legitimately underwrite on credit +
// collateral and have no monthly-revenue requirement. Any single populated
// threshold — FICO, revenue, time-in-business, or a funding ceiling — means the
// row is more than an empty shell and belongs in the matchable pool.
function hasMinViableGuidelines(l: Lender): boolean {
  return (l.min_fico ?? 0) > 0
    || (l.avg_monthly_revenue ?? 0) > 0
    || (l.time_in_business_months ?? 0) > 0
    || (Number(l.max_funding) || 0) > 0;
}


// ─── Props & Types ────────────────────────────────────────────────────────────

export interface LenderMatchProps {
  dealSummary?: Partial<DealSummary>;
  state?: string;
  industry?: string;
}


/** Where the numbers on screen came from — drives the source badge so nobody
 *  mistakes a profile-based match for a statement-verified one. */
type DealSource = "none" | "profile" | "analysis" | "manual";

// ─── Component ────────────────────────────────────────────────────────────────

export default function LenderMatch({ dealSummary: propDeal = DEFAULT_DEAL, state: propState = "", industry: propIndustry = "" }: LenderMatchProps) {
  const searchParams = useSearchParams();
  const pathname = usePathname();

  // Sibling guidelines editor for the current context (admin↔admin, uw↔uw):
  // /admin/uw/lender-match → /admin/uw/lender-guidelines, and likewise for the
  // /underwriting routes. Falls back to the underwriting page if the path is
  // unexpected. Used by the "Add guidelines" shortcut on Incomplete cards.
  const guidelinesHref = (lenderName: string) => {
    const base = pathname?.includes("/lender-match")
      ? pathname.replace("/lender-match", "/lender-guidelines")
      : "/underwriting/lender-guidelines";
    return `${base}?edit=${encodeURIComponent(lenderName)}`;
  };
  const [deal, setDeal] = useState<DealSummary>({ ...DEFAULT_DEAL, ...propDeal });
  const [filterState, setFilterState] = useState(propState || propDeal.state || "");
  const [filterIndustry, setFilterIndustry] = useState(propIndustry || propDeal.industry || "");

  // Accept ?client=<id> from URL so deep-links from the client detail view
  // auto-select the client and load their saved match.
  const initial_client_id = searchParams?.get("client") ?? "";
  // ?business=<id> picks which business of a multi-business client is matched.
  const initial_business_id = searchParams?.get("business") ?? "";
  const [clientList, setClientList] = useState<ClientOption[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string>(initial_client_id);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>(initial_business_id);
  const [isLoadingClient, setIsLoadingClient] = useState(false);
  // Provenance of the numbers currently on screen, surfaced as a badge. A
  // profile-based match is a legitimate match, but the team has to be able to
  // see at a glance that no statements were read.
  const [dealSource, setDealSource] = useState<DealSource>("none");
  const [analysisDate, setAnalysisDate] = useState<string | null>(null);
  const [clientSearch, setClientSearch] = useState("");
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false);
  const clientSearchRef = useRef<HTMLDivElement | null>(null);
  // Multi-select program filter, keyed by normalized specialty. Empty = show all.
  const [selectedSpecialties, setSelectedSpecialties] = useState<Set<string>>(new Set());
  const [showPassedOnly, setShowPassedOnly] = useState(false);

  const toggleSpecialty = (key: string) =>
    setSelectedSpecialties((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // Which result sections are folded shut. Both open by default.
  const [collapsedSections, setCollapsedSections] = useState<{ matched: boolean; incomplete: boolean }>({
    matched: false,
    incomplete: false,
  });
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // The round being matched for. Resolved in loadClientResults alongside the
  // deal criteria, and stamped onto every row saved — without it the
  // assignments cannot be told apart once a second round opens.
  const [activeDealId, setActiveDealId] = useState<string | null>(null);
  const [activeBusinessId, setActiveBusinessId] = useState<string | null>(null);
  // Legacy rows with business_profile_id NULL belong to the primary business,
  // so the save's cleanup scope depends on which kind is being matched.
  const [activeBusinessIsPrimary, setActiveBusinessIsPrimary] = useState(true);
  // What earlier rounds' lenders said, keyed by lender name. Drives the inline
  // warning — UW is never blocked, only told before they pick.
  const [priorOutcomes, setPriorOutcomes] = useState<Map<string, PriorOutcome>>(new Map());

  // Change 2: Approve / Reject decisions
  const [decisions, setDecisions] = useState<Record<string, LenderDecision>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    if (Object.keys(propDeal).length > 0) {
      setDeal((prev) => ({ ...prev, ...propDeal }));
      if (propDeal.state) setFilterState(propDeal.state);
      if (propDeal.industry) setFilterIndustry(propDeal.industry);
    }
  }, [propDeal]);

  useEffect(() => {
    const supabase = createClient();
    supabase
      .from("client_data_vault")
      .select(MATCH_CLIENT_SELECT)
      .order("client_name", { ascending: true })
      .then(({ data }) => {
        if (data) setClientList(data as any as ClientOption[]);
      });
  }, []);

  // Deep-link load: ?client=<id> only ever seeded selectedClientId, so arriving
  // from the client detail view showed the client as selected with an empty
  // deal — the analyst had to re-pick them from the dropdown to get any data.
  // Fire the load once the client list (which loadClientResults reads the
  // profile from) has arrived, and only once per client.
  const deepLinkedRef = useRef<string>("");
  useEffect(() => {
    if (!initial_client_id || clientList.length === 0) return;
    if (deepLinkedRef.current === initial_client_id) return;
    deepLinkedRef.current = initial_client_id;
    loadClientResults(initial_client_id, initial_business_id || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial_client_id, clientList.length]);

  // Close the client search dropdown when clicking outside of it.
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (clientSearchRef.current && !clientSearchRef.current.contains(e.target as Node)) {
        setClientDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // One picker entry per business: a multi-business client is matched (and
  // submitted to lenders) one business at a time, each on its own numbers.
  const matchOptions = useMemo(
    () =>
      clientList.flatMap((c) => {
        const bizs = (c.business_profiles ?? [])
          .slice()
          .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.display_order - b.display_order);
        if (bizs.length < 2) {
          return [{ client: c, businessId: "", companyName: c.company_name }];
        }
        return bizs.map((b) => ({ client: c, businessId: b.id, companyName: b.company_name || c.company_name }));
      }),
    [clientList]
  );

  const selectedOption = useMemo(() => {
    const forClient = matchOptions.filter((o) => o.client.id === selectedClientId);
    return forClient.find((o) => o.businessId === selectedBusinessId) ?? forClient[0];
  }, [matchOptions, selectedClientId, selectedBusinessId]);

  const filteredOptions = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return matchOptions;
    return matchOptions.filter((o) =>
      `${o.companyName ?? ""} ${o.client.client_name ?? ""}`.toLowerCase().includes(q)
    );
  }, [matchOptions, clientSearch]);

  function selectClient(clientId: string, businessId: string) {
    setSelectedClientId(clientId);
    setSelectedBusinessId(businessId);
    setClientDropdownOpen(false);
    setClientSearch("");
    loadClientResults(clientId, businessId || null);
  }

  // Fully reset the tool to its empty state. The ✕ used to only clear the
  // selected id, leaving the loaded deal, filters, and results on screen — which
  // read as a live match with no client. Wipe everything the deal drives.
  function clearSelectedClient() {
    setSelectedClientId("");
    setSelectedBusinessId("");
    setClientSearch("");
    setClientDropdownOpen(false);
    setDeal({ ...DEFAULT_DEAL });
    setDealSource("none");
    setAnalysisDate(null);
    setFilterState("");
    setFilterIndustry("");
    setSelectedSpecialties(new Set());
    setDecisions({});
  }

  /** Hand-edit of any match criterion. Flags the deal as manual so the badge
   *  stops claiming the numbers came straight from the profile or a snapshot. */
  function editDeal(patch: Partial<DealSummary>) {
    setDeal((prev) => ({ ...prev, ...patch }));
    setDealSource((prev) => (prev === "none" ? prev : "manual"));
    setSaveSuccess(false);
  }

  // Two different things come out of one read.
  //
  //   `decisions` — what UW picked LAST TIME on this round, to re-hydrate the
  //   checkboxes. Keyed on the name/specialty/tier composite, because that is
  //   what a checkbox is.
  //
  //   `priorOutcomes` — what lenders on EARLIER rounds actually said. Keyed on
  //   lender name only (see lender-history.ts) and deliberately not used to
  //   filter or disable anything: a decline goes stale, revenue grows, an MCA
  //   gets paid off. UW is told, then decides.
  const loadDecisions = useCallback(
    async (clientId: string, dealId: string | null, biz: BusinessRow | undefined) => {
      if (!clientId) return;
      const businessId = biz?.id ?? null;
      const supabase = createClient();
      // Only this business's rows: another business's lenders are neither its
      // picks nor its history.
      const { data } = await scopeToBusiness(
        supabase
          .from("client_lender_assignments")
          .select(
            "id, lender_name, specialty, tier_label, decision, status, response_notes, funding_deal_id, business_profile_id, assigned_at, admin_review"
          )
          .eq("client_id", clientId),
        biz
      );
      if (!data) return;

      const rows = data as unknown as (LenderAssignmentRow & {
        decision: LenderDecision;
      })[];

      const map: Record<string, LenderDecision> = {};
      rows.forEach((row) => {
        // Only this round's picks pre-tick the grid. A prior round's approvals
        // are history, not a starting position for the round being built.
        const sameRound = !dealId || !row.funding_deal_id || row.funding_deal_id === dealId;
        if (sameRound) {
          map[`${row.lender_name}-${row.specialty ?? ""}-${row.tier_label ?? ""}`] = row.decision;
        }
      });
      setDecisions(map);

      // Rounds for this business, newest first — needed to label an outcome
      // "R1" rather than just "earlier". Best-effort: no rounds, no labels.
      let deals: { id: string }[] = [];
      if (businessId) {
        const { data: dealRows } = await supabase
          .from("funding_deals")
          .select("id")
          .eq("business_profile_id", businessId)
          .order("display_order", { ascending: false })
          .order("created_at", { ascending: false });
        deals = dealRows ?? [];
      }
      setPriorOutcomes(buildPriorOutcomes(rows, deals, dealId));
    },
    []
  );

  // The client profile is the base deal; a saved bank analysis refines it.
  //
  // This used to be analysis-only: no bank_analysis_results row meant the
  // function warned to the console and left the deal at all-zeros, so the tool
  // sat on "Select a client above" and the file could not be matched at all.
  // Plenty of files never need statements read to go out to lenders, and every
  // number the engine needs is already captured at vault creation — so the
  // profile is now always loaded first, and the analysis is layered over it
  // when one exists.
  async function loadClientResults(clientId: string, requestedBusinessId: string | null = null) {
    if (!clientId) return;
    setIsLoadingClient(true);
    const supabase = createClient();
    const client = clientList.find((c) => c.id === clientId);
    if (!client) {
      setIsLoadingClient(false);
      return;
    }
    // Every read and write is for THIS business. On a multi-business client
    // the others have their own numbers, statements and lenders.
    const { deal: newDeal, biz, activeDealId: dealId, analysisDate: aDate, hasAnalysis } =
      await loadBusinessDeal(supabase, client, requestedBusinessId);

    // Held in state so saveAssignments stamps the same round the criteria came
    // from, rather than re-resolving it and racing a round opened meanwhile.
    setActiveBusinessId(biz?.id ?? null);
    setActiveBusinessIsPrimary(biz?.is_primary ?? true);
    setActiveDealId(dealId);

    setDeal(newDeal);
    setDealSource(hasAnalysis ? "analysis" : "profile");
    setAnalysisDate(aDate);
    setFilterState(newDeal.state || "");
    setFilterIndustry(newDeal.industry || "");
    setDecisions({});
    setPriorOutcomes(new Map());
    await loadDecisions(clientId, dealId, biz);
    setIsLoadingClient(false);
  }

  const [lenderData, setLenderData] = useState<Lender[]>([]);
  const [loadingLenders, setLoadingLenders] = useState(true);

  useEffect(() => {
    async function fetchLenders() {
      setLoadingLenders(true);
      const supabase = createClient();
      const { data, error } = await supabase.from("lender_guidelines").select("*");
      if (!error && data) {
        // Deduplicate only — no hasGuidelines filter here.
        // Filtering happens in useMemo against the actual loaded deal.
        // Key includes tier_label so genuine tiers of the same product survive
        // (a lender with 4 MCA tiers keeps all four); only exact dupes collapse.
        const uniqueMap = new Map<string, Lender>();
        (data as Lender[]).forEach((l) => {
          const key = `${l.lender_name}-${l.specialty || ""}-${l.tier_label ?? ""}`;
          if (!uniqueMap.has(key)) uniqueMap.set(key, l);
        });
        setLenderData(Array.from(uniqueMap.values()));
      }
      setLoadingLenders(false);
    }
    fetchLenders();
  }, []);

  // Lenders we can submit to by API get a badge and rank first among the
  // eligible — never above a lender that passes when they don't.
  const connectedLenders = useConnectedLenders();

  const { viableResults, incompleteResults } = useMemo(() => {
    const viable: MatchResult[] = [];
    const incomplete: MatchResult[] = [];

    lenderData.forEach((l) => {
      const res = matchLender(l, deal);
      if (hasMinViableGuidelines(l)) {
        viable.push(res);
      } else {
        incomplete.push(res);
      }
    });

    const rank = (r: MatchResult) => ({
      passed: r.passed,
      flagCount: r.flags.length,
      api: connectedLender(connectedLenders, r.lender.lender_name) !== null,
    });
    viable.sort((a, b) => compareLenderMatches(rank(a), rank(b)));

    incomplete.sort((a, b) => a.lender.lender_name.localeCompare(b.lender.lender_name));

    return { viableResults: viable, incompleteResults: incomplete };
  }, [deal, lenderData, connectedLenders]);

  const passedCount = viableResults.filter((r) => r.passed).length;
  const disqualifiedCount = viableResults.length - passedCount;
  // Deduped program tabs. Rows with drifting spellings ("SBA" / "SBA Loan")
  // collapse to one tab; the label prefers the app's loan-type name, else the
  // most descriptive raw spelling seen.
  const specialtyTabs = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string }>();
    for (const l of lenderData) {
      const raw = l.specialty?.trim() || "Unknown";
      const key = specialtyKey(raw);
      const existing = byKey.get(key);
      const canonical = LOAN_TYPE_BY_KEY.get(key);
      const label = canonical ?? (existing && existing.label.length >= raw.length ? existing.label : raw);
      byKey.set(key, { key, label });
    }
    return Array.from(byKey.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [lenderData]);

  const applyFilters = (list: MatchResult[]) =>
    list.filter((r) => {
      if (showPassedOnly && !r.passed) return false;
      if (selectedSpecialties.size > 0 && !selectedSpecialties.has(specialtyKey(r.lender.specialty)))
        return false;
      return true;
    });

  const filteredViable = applyFilters(viableResults);
  const filteredIncomplete = applyFilters(incompleteResults);

  // When a client loads, default the program filter to their proposed loan
  // type(s) so results lead with the right product; the team can then toggle
  // other tabs to widen the search. Falls back to "all" when no lender offers
  // that product. Keyed on the client + their proposed type so it never clobbers
  // a manual toggle the user makes afterward.
  useEffect(() => {
    const keys = (deal.proposedLoanType || "")
      .split(/[,/&]+/)
      .map((s) => specialtyKey(s))
      .filter((k) => k !== "unknown" && specialtyTabs.some((t) => t.key === k));
    setSelectedSpecialties(new Set(keys));
    // specialtyTabs is derived from lenderData; lenderData.length gates on load
    // without re-firing on unrelated re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClientId, selectedBusinessId, deal.proposedLoanType, lenderData.length]);

  // Three result buckets the analyst actually reasons about, scoped to what's
  // currently shown: clean matches, matches with at least one flag to review,
  // and lenders we can't score because their guidelines are empty.
  const shownEligible = filteredViable.filter((r) => r.passed).length;
  const shownFlagged = filteredViable.length - shownEligible;
  const shownIncomplete = filteredIncomplete.length;

  const decisionKey = (lender: Lender) =>
    `${lender.lender_name}-${lender.specialty ?? ""}-${lender.tier_label ?? ""}`;

  function setDecision(lender: Lender, next: LenderDecision) {
    const key = decisionKey(lender);
    setDecisions((prev) => ({ ...prev, [key]: prev[key] === next ? null : next }));
    setSaveSuccess(false);
  }

  function toggleRecommended(lender: Lender) {
    const key = decisionKey(lender);
    setDecisions((prev) => ({ ...prev, [key]: prev[key] === "approved" ? null : "approved" }));
    setSaveSuccess(false);
  }

  const approvedCount = Object.values(decisions).filter((d) => d === "approved").length;
  const rejectedCount = Object.values(decisions).filter((d) => d === "rejected").length;
  const recommendedCount = approvedCount;

  // Change 3: Save assignments + stamp loan_status_history
  async function saveAssignments() {
    if (!selectedClientId) return;
    setIsSaving(true);
    setSaveSuccess(false);
    const supabase = createClient();

    // Re-running the match clears the previous SUGGESTIONS. Two limits on what
    // that is allowed to touch, both learned the hard way:
    //
    //   1. Only `status = 'pending'` rows. A row that has been submitted, or
    //      that has come back approved / declined / funded, is no longer a
    //      match suggestion — it is the record of what happened, and its
    //      `response_notes` is the decline reason underwriting needs on the
    //      next round. The old rule deleted everything except 'funded', which
    //      quietly destroyed those notes on every re-run. Six declined rows
    //      with written reasons were live in prod under that rule.
    //
    //   2. Only THIS round. Scoped by funding_deal_id so a repeat client's
    //      earlier rounds are untouchable from here. Legacy rows (NULL, written
    //      before per-round tracking) are treated as this round's while the
    //      client has only one — the round-open endpoint retires them onto the
    //      closing deal the moment a second round starts, after which they stop
    //      matching this filter.
    //
    // admin_manual rows are still preserved: the source filter has not moved.
    //
    //   3. Only THIS business. Legacy NULL rows (no deal, no business) are the
    //      primary's, so a secondary business only ever clears rows stamped
    //      with its own id, and the primary never clears another business's
    //      deal-less rows.
    {
      let del = supabase
        .from("client_lender_assignments")
        .delete()
        .eq("client_id", selectedClientId)
        .eq("source", "match_tool")
        .eq("status", "pending");
      if (activeBusinessId && !activeBusinessIsPrimary) {
        del = del.eq("business_profile_id", activeBusinessId);
        del = activeDealId ? del.eq("funding_deal_id", activeDealId) : del.is("funding_deal_id", null);
      } else {
        const ownNull = activeBusinessId
          ? `or(business_profile_id.eq.${activeBusinessId},business_profile_id.is.null)`
          : null;
        if (activeDealId) {
          del = del.or(
            ownNull
              ? `funding_deal_id.eq.${activeDealId},and(funding_deal_id.is.null,${ownNull})`
              : `funding_deal_id.eq.${activeDealId},funding_deal_id.is.null`
          );
        } else {
          del = del.is("funding_deal_id", null);
          if (activeBusinessId) {
            del = del.or(`business_profile_id.eq.${activeBusinessId},business_profile_id.is.null`);
          }
        }
      }
      await del;
    }

    // Only insert lenders UW recommended (decision === "approved").
    // Skipped/unselected matches are simply not stored — admin sees a clean
    // list of what UW chose, not every machine match.
    // Iterate lenderData directly (rather than re-parsing the composite decision
    // key) so tier_label / lender names containing "-" stay intact, and each
    // recommended tier is snapshotted as its own row.
    //
    // admin_review = 'approved' AT INSERT. What UW picks here is cleared for
    // outreach immediately — no separate admin sign-off, same as the manual-add
    // paths. The old gate described a review that does not happen: every
    // match_tool row ever written sat in admin_review='pending' (7 of them, the
    // oldest since 2026-04-15) while every auto-approved manual row moved on to
    // submitted / funded / declined. Admins read the Slack post and act there;
    // an approval queue nobody opens is just a place deals go to stall.
    //
    // The admin KEEPS the veto — flipping a row to 'rejected' on the review card
    // still pulls it out (skipped_by_admin) and the submit route still refuses
    // it. What changed is the default, not the authority.
    //
    // admin_reviewed_by stays null: nobody reviewed it, and stamping a
    // reviewer's id would fabricate an audit trail. admin_reviewed_at records
    // when it was cleared. `source` already tells the two apart.
    const assignedAt = new Date().toISOString();
    const rows = lenderData
      .filter((l) => decisions[decisionKey(l)] === "approved")
      .map((l) => ({
        client_id: selectedClientId,
        lender_name: l.lender_name,
        specialty: l.specialty ?? null,
        tier_label: l.tier_label ?? null,
        decision: "approved" as const,
        payment_type: l.payment_type ?? null,
        min_funding: l.min_funding ?? null,
        max_funding: l.max_funding ?? null,
        assigned_at: assignedAt,
        source: "match_tool",
        admin_review: "approved" as const,
        admin_reviewed_at: assignedAt,
        // The round this match belongs to. Null only when the client has no
        // funding_deals row at all, which is the pre-rounds shape; everything
        // downstream reads null as "legacy, oldest round".
        business_profile_id: activeBusinessId,
        funding_deal_id: activeDealId,
      }));

    if (rows.length > 0) {
      await supabase.from("client_lender_assignments").insert(rows);
      const recommendedNames = rows
        .map((r) => {
          const prog = [r.specialty, r.tier_label].filter(Boolean).join(" · ");
          return `${r.lender_name}${prog ? ` (${prog})` : ""}`;
        })
        .join(", ");
      await supabase.from("loan_status_history").insert({
        client_vault_id: selectedClientId,
        // The stage moves on the matched business's round, not the client's
        // first business.
        business_profile_id: activeBusinessId,
        funding_deal_id: activeDealId,
        status: "lender_matched",
        changed_by_role: "underwriting",
        note: `${rows.length} lender${rows.length > 1 ? "s" : ""} selected and cleared for submission: ${recommendedNames}`,
      });
    }

    // Fan out admin notifications (best-effort, non-blocking for UX).
    // These are INFORMATIONAL now, not a handoff — the lenders are already
    // submittable when this fires. The Slack post is where admins actually read
    // it and is the place to raise an objection.
    try {
      const { notified, emailed, admins } = await notifyAdminsOfLenderMatchSaved(
        selectedClientId,
        rows.map((r) => ({ lender_name: r.lender_name, specialty: r.specialty })),
        // Ship the basis with the notification: an admin deciding whether to
        // veto a lender needs to know whether statements were read or whether
        // this ran on intake data.
        {
          basis: dealSource === "none" ? "profile" : dealSource,
          analysis_date: analysisDate,
          fico: deal.fico,
          tib_months: deal.tibMonths,
          avg_revenue: deal.avgRevenue,
          num_open_positions: deal.numOpenPositions,
          capital_requested: deal.capitalRequested,
        }
      );
      if (rows.length === 0) {
        toast.success("Cleared selections");
      } else if (admins === 0) {
        toast.warning("Saved and ready to submit, but no admins are configured to notify");
      } else {
        toast.success(
          `Ready to submit · ${notified}/${admins} admin${admins > 1 ? "s" : ""} notified${emailed > 0 ? `, ${emailed} emailed` : ""}`
        );
      }
    } catch (err) {
      console.error("admin notify failed (non-fatal):", err);
    }

    setIsSaving(false);
    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 3000);
  }

  const dataEntered = deal.fico || deal.tibMonths || deal.avgRevenue || filterState || filterIndustry;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-700 space-y-4 p-4">
      {/* Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between flex-wrap gap-3 mb-3">
          <div className="flex-1 min-w-0">
            <div className="text-base font-semibold text-cb-navy">Lender match</div>
            <div className="flex items-center gap-3 mt-2">
              <div ref={clientSearchRef} className="relative flex-1 min-w-[280px]">
                <div className="relative">
                  <svg
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    viewBox="0 0 24 24"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  <input
                    type="text"
                    value={clientDropdownOpen ? clientSearch : selectedOption ? `${selectedOption.companyName} (${selectedOption.client.client_name})` : clientSearch}
                    placeholder="Search by client or company..."
                    onChange={(e) => {
                      setClientSearch(e.target.value);
                      if (!clientDropdownOpen) setClientDropdownOpen(true);
                    }}
                    onFocus={() => {
                      setClientDropdownOpen(true);
                      setClientSearch("");
                    }}
                    className="w-full bg-white border border-slate-200 rounded-lg pl-8 pr-7 py-1.5 text-sm text-slate-900 focus:outline-none focus:border-cb-navy"
                  />
                  {selectedClientId && (
                    <button
                      type="button"
                      onClick={clearSelectedClient}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-sm leading-none"
                      aria-label="Clear selection"
                    >
                      ✕
                    </button>
                  )}
                </div>
                {clientDropdownOpen && (
                  <div className="absolute z-20 mt-1 w-full max-h-72 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-sm">
                    {filteredOptions.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-slate-500">No matching client found</div>
                    ) : (
                      filteredOptions.map((o) => (
                        <button
                          key={`${o.client.id}:${o.businessId}`}
                          type="button"
                          onClick={() => selectClient(o.client.id, o.businessId)}
                          className={`w-full text-left px-3 py-2 text-sm hover:bg-slate-50 ${
                            o === selectedOption ? "bg-slate-50 text-cb-navy" : "text-slate-700"
                          }`}
                        >
                          <span className="font-medium">{o.companyName}</span>
                          <span className="text-slate-500"> ({o.client.client_name})</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
              {isLoadingClient && <span className="text-xs text-slate-500">Loading…</span>}
            </div>
          </div>
          {dataEntered && (
            <div className="flex items-center gap-5">
              <div className="flex flex-col items-end">
                <span className="text-xs text-slate-500">Eligible</span>
                <span className="text-lg font-semibold tabular-nums text-cb-navy">{passedCount}</span>
              </div>
              <div className="flex flex-col items-end">
                <span className="text-xs text-slate-500">Disqualified</span>
                <span className="text-lg font-semibold tabular-nums text-cb-navy">{disqualifiedCount}</span>
              </div>
              <div className="flex flex-col items-end">
                <span className="text-xs text-slate-500">Recommended</span>
                <span className="text-lg font-semibold tabular-nums text-cb-navy">{recommendedCount}</span>
              </div>
            </div>
          )}
        </div>
        {/* Source badge — a profile-based match is valid, but it must never be
            mistaken for one backed by read statements. */}
        {dealSource !== "none" && (
          <div className="flex items-center gap-3 flex-wrap mb-2">
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                dealSource === "analysis"
                  ? "text-cb-emerald700"
                  : dealSource === "manual"
                    ? "text-amber-700"
                    : "text-slate-600"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  dealSource === "analysis" ? "bg-cb-mint" : dealSource === "manual" ? "bg-amber-500" : "bg-slate-300"
                }`}
                aria-hidden
              />
              {dealSource === "analysis"
                ? `Bank analysis${analysisDate ? ` · ${new Date(analysisDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}`
                : dealSource === "manual"
                  ? "Manually adjusted"
                  : "Client profile · no bank analysis"}
            </span>
            {dealSource === "profile" && (
              <span className="text-xs text-slate-500">
                Matching on vault intake data — daily balance and negative days unknown, so those rules are skipped
              </span>
            )}
          </div>
        )}

        {/* Match criteria — editable.
            These are the values the engine runs on, wherever they came from.
            They have to be editable because a file with no bank analysis still
            has numbers only the analyst knows (negative days, daily balance,
            an updated FICO pull), and because a stale profile figure shouldn't
            force a full statement analysis just to re-run the match. */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-2">
          {([
            { key: "fico", label: "FICO", value: deal.fico, money: false },
            { key: "tibMonths", label: "TIB (mo)", value: deal.tibMonths, money: false },
            { key: "avgRevenue", label: "Avg mo revenue", value: deal.avgRevenue, money: true },
            { key: "avgMonthlyDeposits", label: "Avg mo deposits", value: deal.avgMonthlyDeposits, money: true },
            { key: "avgDailyBalance", label: "Avg daily bal", value: deal.avgDailyBalance, money: true },
            { key: "totalNegDays", label: "Neg days", value: deal.totalNegDays, money: false },
            { key: "numOpenPositions", label: "Positions", value: deal.numOpenPositions, money: false },
            { key: "capitalRequested", label: "Requested", value: deal.capitalRequested, money: true },
          ] as const).map(({ key, label, value, money }) => (
            <div key={key} className="bg-white border border-slate-200 rounded-lg px-2 py-1.5">
              <label className="block text-[11px] text-slate-500 mb-0.5">{label}</label>
              <div className="flex items-center gap-0.5">
                {money && <span className="text-xs text-slate-500">$</span>}
                <input
                  type="number"
                  min={0}
                  value={value || ""}
                  placeholder="—"
                  onChange={(e) => editDeal({ [key]: Number(e.target.value) || 0 } as Partial<DealSummary>)}
                  className="w-full bg-transparent text-sm font-semibold tabular-nums text-cb-navy focus:outline-none placeholder:text-slate-300 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>
            </div>
          ))}
          <label className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 flex flex-col justify-between cursor-pointer">
            <span className="text-[11px] text-slate-500 mb-0.5">Bankruptcy</span>
            <span className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={deal.hasBankruptcy}
                onChange={(e) => editDeal({ hasBankruptcy: e.target.checked })}
                className="accent-cb-navy"
              />
              <span className="text-sm font-semibold text-cb-navy">{deal.hasBankruptcy ? "Yes" : "No"}</span>
            </span>
          </label>
        </div>

        {/* Read-only context from the file — not match inputs, but the analyst
            reads them alongside the criteria. */}
        <div className="flex flex-wrap gap-2 mt-2">
          {[
            { label: "Type", value: deal.proposedLoanType || null },
            { label: "Purpose", value: deal.loanPurpose || null },
            { label: "Start date", value: deal.businessStartDate || null },
            { label: "Owners", value: deal.numOwners || null },
          ]
            .filter((p) => p.value !== null)
            .map(({ label, value }) => (
              <div key={label} className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1">
                <span className="text-xs text-slate-500">{label}</span>
                <span className="text-xs font-medium tabular-nums text-slate-700">{value}</span>
              </div>
            ))}
        </div>

        {/* Ownership Details */}
        {deal.ownershipDetails.length > 0 && (
          <div className="mt-4 pt-4 border-t border-slate-200">
            <div className="text-sm font-semibold text-cb-navy mb-2">Ownership structure</div>
            <div className="flex flex-wrap gap-4">
              {deal.ownershipDetails.map((owner, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                  <span className="text-xs text-slate-600">{owner.name}</span>
                  <span className="text-xs font-medium tabular-nums text-slate-700">{owner.pct}%</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {loadingLenders && (
        <div className="text-sm text-slate-500">Loading lender guidelines…</div>
      )}

      {/* Match Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="text-sm font-semibold text-cb-navy mb-3">Match filters</div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-slate-500 block mb-1">Business state</label>
            <input
              type="text"
              value={filterState}
              onChange={(e) => {
                const val = e.target.value.toUpperCase().slice(0, 2);
                setFilterState(val);
                setDeal((prev) => ({ ...prev, state: val }));
              }}
              placeholder="FL"
              className="w-full bg-slate-50 border border-slate-200 rounded px-2 py-1.5 text-sm text-slate-900 uppercase focus:outline-none focus:border-cb-navy transition-colors"
            />
          </div>
          <div>
            <label className="text-xs text-slate-500 block mb-1">Industry / business type</label>
            <NaicsCombobox
              value={filterIndustry}
              onChange={(val) => {
                setFilterIndustry(val);
                setDeal((prev) => ({ ...prev, industry: val }));
              }}
              placeholder="Select NAICS industry…"
              triggerClassName="bg-slate-50 py-1.5 rounded"
            />
          </div>
        </div>
      </div>

      {/* Eligibility bar */}
      {dataEntered && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-semibold text-cb-navy">Eligibility</span>
            <span className="text-xs tabular-nums text-slate-500">
              {viableResults.length > 0 ? Math.round((passedCount / viableResults.length) * 100) : 0}% of viable lenders ({viableResults.length} with full guidelines)
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-cb-navy transition-[width] duration-500"
              style={{ width: `${viableResults.length > 0 ? (passedCount / viableResults.length) * 100 : 0}%` }}
            />
          </div>
        </div>
      )}

      {!dataEntered && (
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
          Select a client above to load their file and run lender matching. A bank analysis is used when one exists — otherwise the match runs on the profile captured at vault creation.
        </div>
      )}

      {/* Save bar — UW saves their selection; it is submittable on save and
          admins are notified for information. */}
      {selectedClientId && recommendedCount > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 flex items-center justify-between flex-wrap gap-3">
          <div className="text-sm text-slate-600">
            <span className="font-semibold tabular-nums text-cb-navy">{recommendedCount} selected</span>
            {" · ready to submit on save · admin notified in Slack"}
          </div>
          <div className="flex items-center gap-3">
            {saveSuccess && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-cb-emerald700">
                <span className="h-1.5 w-1.5 rounded-full bg-cb-mint" aria-hidden />
                Saved
              </span>
            )}
            <button
              onClick={saveAssignments}
              disabled={isSaving}
              className="px-4 py-1.5 text-sm font-medium rounded-lg bg-cb-navy text-white hover:bg-cb-navy/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? "Saving…" : "Save assignments"}
            </button>
          </div>
        </div>
      )}

      {/* Results summary — at-a-glance breakdown of the three result buckets */}
      {dataEntered && (
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-1.5 text-sm text-slate-600">
              <span className="h-1.5 w-1.5 rounded-full bg-cb-mint" aria-hidden />
              Eligible
            </div>
            <div className="text-2xl font-semibold tabular-nums text-cb-navy mt-1">{shownEligible}</div>
            <div className="text-xs text-slate-500 mt-0.5">Meets all criteria</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-1.5 text-sm text-slate-600">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />
              Flagged
            </div>
            <div className="text-2xl font-semibold tabular-nums text-cb-navy mt-1">{shownFlagged}</div>
            <div className="text-xs text-slate-500 mt-0.5">Has issues to review</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-1.5 text-sm text-slate-600">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-300" aria-hidden />
              Not scored
            </div>
            <div className="text-2xl font-semibold tabular-nums text-cb-navy mt-1">{shownIncomplete}</div>
            <div className="text-xs text-slate-500 mt-0.5">No guidelines — pick by hand</div>
          </div>
        </div>
      )}

      {/* Program tabs + results only render once a client's deal is loaded.
          Without a deal there's nothing to check against, so the matcher flags
          nothing and every lender trivially "passes" — a misleading full
          Eligible list. Gate the whole block on dataEntered. */}
      {dataEntered && (
      <>
      {/* Program tabs — multi-select. Empty selection = all programs. Defaults to
          the client's proposed loan type when a client is loaded. */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => setSelectedSpecialties(new Set())}
          className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors ${selectedSpecialties.size === 0
              ? "bg-cb-navy border-cb-navy text-white"
              : "bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:text-cb-navy"
            }`}
        >
          All
        </button>
        {specialtyTabs.map((tab) => {
          const active = selectedSpecialties.has(tab.key);
          return (
            <button
              key={tab.key}
              onClick={() => toggleSpecialty(tab.key)}
              aria-pressed={active}
              className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors ${active
                  ? "bg-cb-navy border-cb-navy text-white"
                  : "bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:text-cb-navy"
                }`}
            >
              {tab.label}
            </button>
          );
        })}
        <button
          onClick={() => setShowPassedOnly(!showPassedOnly)}
          className={`px-3 py-1 text-xs font-medium rounded-lg border transition-colors ${showPassedOnly
              ? "bg-slate-100 border-slate-300 text-cb-navy"
              : "bg-white border-slate-200 text-slate-600 hover:border-slate-300 hover:text-cb-navy"
            }`}
        >
          {showPassedOnly ? "Eligible only" : "Show all"}
        </button>
        <span className="text-xs tabular-nums text-slate-500 ml-auto">
          {selectedSpecialties.size > 0 && (
            <button
              onClick={() => setSelectedSpecialties(new Set())}
              className="text-cb-navy hover:text-cb-navy/80 underline mr-2"
            >
              Clear {selectedSpecialties.size}
            </button>
          )}
          {filteredViable.length + filteredIncomplete.length} shown
        </span>
      </div>

      {/* Matched Lenders Section */}
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setCollapsedSections((s) => ({ ...s, matched: !s.matched }))}
          className="flex items-center gap-3 w-full group"
        >
          <div className="h-px flex-1 bg-slate-100" />
          <span className="flex items-center gap-1.5 text-sm font-semibold text-cb-navy group-hover:text-cb-navy/80 transition-colors">
            <span className="text-[8px] leading-none inline-block w-2 text-slate-400">{collapsedSections.matched ? "▶" : "▼"}</span>
            Matched lenders <span className="font-normal tabular-nums text-slate-500">({filteredViable.length})</span>
          </span>
          <div className="h-px flex-1 bg-slate-100" />
        </button>

        {!collapsedSections.matched && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {filteredViable.length === 0 && (
            <div className="lg:col-span-2 py-8 text-center border border-dashed border-slate-200 rounded-xl">
              <span className="text-sm text-slate-500">No matched lenders found</span>
            </div>
          )}
          {filteredViable.map((result, i) => renderLenderCard(result, `viable-${i}`))}
        </div>
        )}
      </div>

      {/* Incomplete Guidelines Section */}
      <div className="space-y-3 pt-4">
        <button
          type="button"
          onClick={() => setCollapsedSections((s) => ({ ...s, incomplete: !s.incomplete }))}
          className="flex items-center gap-3 w-full group"
        >
          <div className="h-px flex-1 bg-slate-100" />
          <span className="flex items-center gap-1.5 text-sm font-semibold text-cb-navy group-hover:text-cb-navy/80 transition-colors">
            <span className="text-[8px] leading-none inline-block w-2 text-slate-400">{collapsedSections.incomplete ? "▶" : "▼"}</span>
            Incomplete guidelines <span className="font-normal tabular-nums text-slate-500">({filteredIncomplete.length})</span>
          </span>
          <div className="h-px flex-1 bg-slate-100" />
        </button>

        {!collapsedSections.incomplete && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {filteredIncomplete.length === 0 && (
            <div className="lg:col-span-2 py-8 text-center border border-dashed border-slate-200 rounded-xl">
              <span className="text-sm text-slate-500">No lenders with incomplete guidelines</span>
            </div>
          )}
          {filteredIncomplete.map((result, i) => renderLenderCard(result, `incomplete-${i}`, true))}
        </div>
        )}
      </div>
      </>
      )}
    </div>
  );

  function renderLenderCard(result: MatchResult, key: string, isIncomplete = false) {
    const dKey = decisionKey(result.lender);
    const decision = decisions[dKey] ?? null;
    // What this lender said on an earlier round, if anything. Advisory only —
    // it never disables the checkbox. A decline can be months stale and the
    // file may have changed underneath it; UW is told and decides.
    const prior = priorOutcomes.get(result.lender.lender_name) ?? null;
    const isExpanded = expandedKey === key;
    const minF = typeof result.lender.min_funding === "number" ? result.lender.min_funding : null;
    const maxF = typeof result.lender.max_funding === "number" ? result.lender.max_funding : null;

    // Selected cards get a navy border; everything else stays neutral.
    const cardBorder =
      decision === "approved" ? "border-cb-navy" :
        decision === "rejected" ? "border-amber-300" :
          "border-slate-200 hover:border-slate-300";

    // Status text next to the dot — the single most useful label for triaging a card.
    const statusPill = isIncomplete
      ? { text: "Incomplete", cls: "text-slate-500" }
      : result.passed
        ? { text: "Eligible", cls: "text-cb-emerald700" }
        : { text: `${result.flags.length} issue${result.flags.length === 1 ? "" : "s"}`, cls: "text-red-600" };

    return (
      <div key={key} className={`rounded-xl border bg-white transition-colors ${cardBorder}`}>
        <div
          className="flex items-start gap-3 px-3 pt-3 pb-2 cursor-pointer"
          onClick={() => setExpandedKey(isExpanded ? null : key)}
        >
          <div
            className={`mt-2 flex-shrink-0 h-1.5 w-1.5 rounded-full ${isIncomplete ? 'bg-slate-300' : (result.passed ? "bg-cb-mint" : "bg-red-500")}`}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold text-cb-navy">{result.lender.lender_name}</span>
              {connectedLender(connectedLenders, result.lender.lender_name) && (
                <span
                  title="Submits directly by API from the client file"
                  className="text-[11px] font-medium border rounded px-1.5 py-0.5 bg-white text-slate-600 border-slate-200"
                >
                  API
                </span>
              )}
              <span className={`text-xs font-medium ${statusPill.cls}`}>
                {statusPill.text}
              </span>
              {result.lender.specialty && (
                <span className="text-[11px] border rounded px-1.5 py-0.5 bg-white text-slate-600 border-slate-200">
                  {result.lender.specialty}
                </span>
              )}
              {result.lender.tier_label && (
                <span className="text-[11px] border rounded px-1.5 py-0.5 bg-white text-slate-600 border-slate-200">
                  {result.lender.tier_label}
                </span>
              )}
              {(minF || maxF) && (
                <span className="text-xs tabular-nums text-slate-500">
                  {minF ? `$${(minF / 1000).toFixed(0)}K` : ""}
                  {minF && maxF ? " – " : ""}
                  {maxF ? `$${(maxF / 1000).toFixed(0)}K` : ""}
                </span>
              )}
              {decision === "approved" && (
                <span className="text-xs font-medium text-cb-navy">
                  Recommended
                </span>
              )}
              {prior && (
                <span
                  title={describeOutcome(prior)}
                  className={`inline-flex items-center gap-1 text-xs font-medium before:h-1.5 before:w-1.5 before:rounded-full before:content-[''] ${
                    prior.status === "funded"
                      ? "text-cb-emerald700 before:bg-cb-mint"
                      : prior.is_warning
                        ? "text-amber-700 before:bg-amber-500"
                        : "text-slate-600 before:bg-slate-300"
                  }`}
                >
                  {prior.round_no ? `R${prior.round_no} ` : ""}
                  {prior.status === "funded"
                    ? "funded"
                    : prior.status === "declined_by_lender"
                      ? "declined"
                      : prior.status === "approved_by_lender"
                        ? "approved"
                        : "submitted"}
                </span>
              )}
            </div>
            {/* The reason, spelled out. The badge alone says "they passed";
                what UW actually acts on is WHY, and whether it still holds. */}
            {prior?.note && (
              <div
                className={`text-xs mt-1 ${prior.is_warning ? "text-amber-700" : "text-slate-500"}`}
              >
                {describeOutcome(prior)}
              </div>
            )}
            {!isIncomplete && result.passed && result.warnings.length === 0 && (
              <div className="text-xs text-slate-500 mt-0.5">Meets all entered criteria</div>
            )}
            {isIncomplete && (
              <div className="text-xs text-slate-500 mt-0.5">
                Not scored — no guidelines on file, selectable anyway
              </div>
            )}
            {result.flags.length > 0 && !isIncomplete && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5">
                {result.flags.slice(0, 2).map((f, fi) => (
                  <span key={fi} className="inline-flex items-center gap-1.5 text-xs text-red-600">
                    <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-hidden />
                    {f}
                  </span>
                ))}
                {result.flags.length > 2 && (
                  <span className="text-xs tabular-nums text-slate-500">+{result.flags.length - 2} more</span>
                )}
              </div>
            )}
            {result.warnings.map((w, wi) => (
              <div key={wi} className="flex items-center gap-1.5 text-xs text-amber-700 mt-0.5">
                <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" aria-hidden />
                {w}
              </div>
            ))}
          </div>
          <span className="text-slate-400 text-xs flex-shrink-0 mt-1">{isExpanded ? "▲" : "▼"}</span>
        </div>

        {/* Action row.
            EVERY card can be selected, including the ones with no guidelines.
            Incomplete used to offer only "+ Add guidelines", which made an
            unscoreable lender unselectable — and some lenders simply never give
            us their guidelines, so the card was a dead end for exactly the
            lenders that need to be picked by hand. Adding guidelines is still
            offered there, as the secondary action it actually is. */}
        <div className="flex items-center gap-2 px-3 pb-3">
          <button
            onClick={() => toggleRecommended(result.lender)}
            className={`flex-1 py-1.5 text-xs font-medium rounded-lg border transition-colors ${decision === "approved"
                ? "bg-cb-navy border-cb-navy text-white hover:bg-cb-navy/90"
                : "bg-white border-slate-200 text-cb-navy hover:bg-slate-50 hover:border-slate-300"
              }`}
          >
            {decision === "approved" ? "Selected — click to remove" : "Select for submission"}
          </button>
          {isIncomplete && (
            <Link
              href={guidelinesHref(result.lender.lender_name)}
              onClick={(e) => e.stopPropagation()}
              className="py-1.5 px-3 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-cb-navy hover:border-slate-300 transition-colors text-center whitespace-nowrap"
            >
              Add guidelines
            </Link>
          )}
        </div>

        {isExpanded && (
          <div className="px-3 pb-3 border-t border-slate-200 pt-3 space-y-2">
            <div className="grid grid-cols-2 gap-2 text-xs">
              {([
                ["Min FICO", result.lender.min_fico ?? "—"],
                ["Min TIB", result.lender.time_in_business_months ? `${result.lender.time_in_business_months}mo` : "—"],
                ["Min monthly revenue", result.lender.avg_monthly_revenue ? fmt$(result.lender.avg_monthly_revenue) : "—"],
                ["Max neg days", result.lender.negative_days ?? "—"],
                ["Min positions", result.lender.min_positions ?? "—"],
                ["Max positions", result.lender.number_of_positions ?? "—"],
                ["Payment type", result.lender.payment_type ?? "—"],
                ["Bankruptcies OK", result.lender.bankruptcies ?? "—"],
                ["Restricted states", result.lender.restricted_states || "None"],
              ] as [string, string | number][]).map(([label, val]) => (
                <div key={label} className="flex justify-between gap-2 bg-slate-50 rounded px-2 py-1">
                  <span className="text-slate-500">{label}</span>
                  <span className={`tabular-nums text-right ${val === 0 || val === "—" ? 'text-slate-400' : 'text-slate-700'}`}>{String(val)}</span>
                </div>
              ))}
            </div>
            {result.lender.preferred_industries && (
              <div className="bg-slate-50 rounded px-2 py-2">
                <div className="text-xs font-medium text-cb-navy mb-1">Preferred industries</div>
                <div className="text-xs text-slate-600 leading-relaxed">{result.lender.preferred_industries}</div>
              </div>
            )}
            {result.lender.restricted_industries && (
              <div className="bg-slate-50 rounded px-2 py-2">
                <div className="text-xs font-medium text-cb-navy mb-1">Restricted industries</div>
                <div className="text-xs text-slate-600 leading-relaxed">{result.lender.restricted_industries}</div>
              </div>
            )}
            {result.lender.restricted_industry_exceptions && (
              <div className="bg-slate-50 rounded px-2 py-2">
                <div className="text-xs font-medium text-cb-navy mb-1">Exceptions</div>
                <div className="text-xs text-slate-600 leading-relaxed">{result.lender.restricted_industry_exceptions}</div>
              </div>
            )}
            {result.lender.additional_info && (
              <div className="bg-slate-50 rounded px-2 py-2">
                <div className="text-xs font-medium text-cb-navy mb-1">Additional notes</div>
                <div className="text-xs text-slate-600 leading-relaxed">{result.lender.additional_info}</div>
              </div>
            )}
            {result.flags.length > 0 && !isIncomplete && (
              <div className="space-y-1">
                {result.flags.map((f, fi) => (
                  <div key={fi} className="flex items-center gap-1.5 text-xs text-red-600">
                    <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-red-500" aria-hidden />
                    {f}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
}
