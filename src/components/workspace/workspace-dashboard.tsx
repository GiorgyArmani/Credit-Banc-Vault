"use client";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import { canUseAdvisorWorkspace } from "@/lib/auth/roles";
import {
  Users,
  FileText,
  Clock,
  Upload,
  Zap,
  Compass,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import AdvisorWebsiteTour from "@/components/tour/advisor-website-tour";
import { getBulkLatestStatus, type LoanStatus } from "@/app/actions/pipeline";
import { LoanPipelineBadge } from "@/components/loan-pipeline-status";

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2";
const CARD = "rounded-2xl border border-black/5 bg-white p-5 sm:p-6";
const ROW = `-mx-2 flex w-full items-center justify-between gap-3 rounded-lg px-2 py-3 text-left transition-colors hover:bg-cb-cream ${FOCUS}`;

/** Fallback label when a submission has no pipeline status yet. */
const SUBMISSION_LABEL: Record<string, string> = {
  locked: "Approved",
  documents_requested: "Needs documents",
  submitted: "Submitted",
};

function Stat({ label, value, note }: { label: string; value: string | number; note: string }) {
  return (
    <div className="bg-white p-5">
      <p className="text-sm text-slate-600">{label}</p>
      <p className="mt-1 font-headline text-3xl font-semibold tabular-nums text-cb-navy">{value}</p>
      <p className="mt-1 text-xs text-slate-500">{note}</p>
    </div>
  );
}

/**
 * Workspace Dashboard
 *
 * The landing dashboard for anyone who works deals. Rendered by three portals,
 * differing only in `basePath`:
 *   /advisor/dashboard   staff advisors
 *   /admin               admins
 *   /partner             external partner advisors working their own deals
 *
 * Every stat, list and feed below is scoped to files the caller owns or follows.
 * That scoping is convenience — RLS enforces the same bound independently via
 * is_assigned_advisor_for().
 */
export function WorkspaceDashboard({
  basePath,
  /** What this portal calls the person looking at it. External partners are
   *  "Referral Partner" throughout the UI — `partner_advisor` is the internal
   *  role name and is never shown to them. */
  roleLabel = "Advisor",
}: {
  basePath: string;
  roleLabel?: string;
}) {
  // State management
  interface AdvisorUserProfile {
    id: string;
    first_name: string;
    role: string;
    email: string;
  }

  interface RecentApp {
    id: string;
    client_name: string;
    company_name: string;
    status: string;
    submitted_at: string;
    vault_id?: string;
    pipeline_status?: LoanStatus;
  }

  interface ActivityItem {
    id: string;
    client_name: string;
    file_name: string;
    created_at: string;
  }

  const [userData, setUserData] = useState<AdvisorUserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [stats, setStats] = useState({
    totalClients: 0,
    pendingApplications: 0,
    approvedApplications: 0,
    successRate: 0
  });
  const [recentApps, setRecentApps] = useState<RecentApp[]>([]);
  const [recentActivity, setRecentActivity] = useState<ActivityItem[]>([]);

  const router = useRouter();
  const supabase = createClient();

  /**
   * Fetch user authentication data and user profile
   */
  useEffect(() => {
    async function loadUserData() {
      try {
        // Get authenticated user
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
          router.push("/auth/login");
          return;
        }

        // Get user profile from public.users table
        const { data: profile, error: profileError } = await supabase
          .from("users")
          .select("*")
          .eq("id", user.id)
          .single();

        if (profileError) throw profileError;

        // Must be able to work deals: advisor, partner_advisor or admin.
        if (!canUseAdvisorWorkspace(profile.role)) {
          router.push("/dashboard"); // Redirect to regular dashboard
          return;
        }

        // Fetch advisor id from advisors table
        let advisorId = null;
        let { data: advisor_data, error: advisor_error } = await supabase
          .from("advisors")
          .select("id")
          .eq("user_id", user.id)
          .maybeSingle();

        if (!advisor_data && !advisor_error) {
          const email_query = await supabase
            .from("advisors")
            .select("id")
            .eq("email", profile.email)
            .maybeSingle();

          advisor_data = email_query.data;
          if (advisor_data) {
            await supabase.from("advisors").update({ user_id: user.id }).eq("id", advisor_data.id);
          }
        }

        if (advisor_data) {
          advisorId = advisor_data.id;
        }

        setUserData(profile);

        // Load advisor statistics
        if (advisorId) {
          await loadStats(advisorId);
        }

      } catch (error) {
        console.error("Error loading user data:", error);
      } finally {
        setIsLoading(false);
      }
    }

    loadUserData();
  }, [router, supabase]);

  /**
   * Load advisor statistics from database
   */
  async function loadStats(advisorId: string) {
    try {
      // Build the set of client vaults this advisor can see: owned + followed.
      const [{ data: owned }, { data: followed }] = await Promise.all([
        supabase.from("client_data_vault").select("id, user_id").eq("advisor_id", advisorId),
        supabase.from("client_followers").select("client_vault_id").eq("advisor_id", advisorId),
      ]);

      const vaultIdSet = new Set<string>();
      const ownerUserIds = new Set<string>();
      owned?.forEach(r => { vaultIdSet.add(r.id); ownerUserIds.add(r.user_id); });
      followed?.forEach((r: any) => vaultIdSet.add(r.client_vault_id));

      // Resolve user_ids for followed vaults
      let allClientUserIds = Array.from(ownerUserIds);
      if (followed && followed.length > 0) {
        const followedIds = followed.map((r: any) => r.client_vault_id);
        const { data: followedVaults } = await supabase
          .from("client_data_vault")
          .select("user_id")
          .in("id", followedIds);
        followedVaults?.forEach((v: any) => allClientUserIds.push(v.user_id));
      }

      const accessibleVaultIds = Array.from(vaultIdSet);
      const hasAny = accessibleVaultIds.length > 0;

      // 1. Total Clients
      const totalClients = accessibleVaultIds.length;

      // 2. Pending Applications ('submitted' and 'documents_requested')
      const { count: pendingApplications } = hasAny
        ? await supabase
            .from("submissions")
            .select("*", { count: "exact", head: true })
            .in("user_id", allClientUserIds)
            .in("status", ["submitted", "documents_requested"])
        : { count: 0 };

      // 3. Approved ('locked')
      const { count: approvedApplications } = hasAny
        ? await supabase
            .from("submissions")
            .select("*", { count: "exact", head: true })
            .in("user_id", allClientUserIds)
            .eq("status", "locked")
        : { count: 0 };

      const allCompleted = approvedApplications || 0;
      const totalSubs = (pendingApplications || 0) + allCompleted;
      const successRate = totalSubs > 0 ? Math.round((allCompleted / totalSubs) * 100) : 0;

      setStats({
        totalClients,
        pendingApplications: pendingApplications || 0,
        approvedApplications: allCompleted,
        successRate
      });

      // Fetch recent applications
      const { data: recentSubsData } = hasAny
        ? await supabase
            .from("submissions")
            .select(`
              id,
              status,
              submitted_at,
              client_data_vault (
                id,
                client_name,
                company_name
              )
            `)
            .in("user_id", allClientUserIds)
            .order("submitted_at", { ascending: false })
            .limit(5)
        : { data: null as any };

      if (recentSubsData) {
        const apps = recentSubsData.map((s: any) => ({
          id: s.id,
          status: s.status,
          submitted_at: s.submitted_at || new Date().toISOString(),
          client_name: s.client_data_vault?.client_name || s.client_data_vault?.[0]?.client_name || 'Unknown Client',
          company_name: s.client_data_vault?.company_name || s.client_data_vault?.[0]?.company_name || 'Unknown Company',
          vault_id: s.client_data_vault?.id || s.client_data_vault?.[0]?.id,
        }));

        // Bulk-fetch pipeline statuses for recent apps
        const vaultIds = apps.map((a: any) => a.vault_id).filter(Boolean);
        if (vaultIds.length > 0) {
          const pipelineMap = await getBulkLatestStatus(vaultIds);
          apps.forEach((a: any) => {
            if (a.vault_id) a.pipeline_status = pipelineMap.get(a.vault_id) ?? "created";
          });
        }

        setRecentApps(apps);
      }

      // Fetch recent activity — for accessible clients (owned + followed)
      const { data: clientsData } = hasAny
        ? await supabase
            .from("client_data_vault")
            .select("user_id, client_name")
            .in("id", accessibleVaultIds)
        : { data: null as any };

      if (clientsData && clientsData.length > 0) {
        const clientMap = new Map();
        clientsData.forEach((c: any) => clientMap.set(c.user_id, c.client_name));

        const clientIds = clientsData.map((c: any) => c.user_id);
        const { data: recentDocs } = await supabase
          .from("user_documents")
          .select("id, name, upload_date, user_id")
          .in("user_id", clientIds)
          .order("upload_date", { ascending: false })
          .limit(5);

        if (recentDocs) {
          setRecentActivity(recentDocs.map(d => ({
            id: d.id,
            client_name: clientMap.get(d.user_id) || 'Unknown Client',
            file_name: d.name || 'Document',
            created_at: d.upload_date
          })));
        }
      }
    } catch (error) {
      console.error("Error loading stats:", error);
    }
  }

  function formatDate(dateStr: string) {
    if (!dateStr) return "";
    return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  /**
   * Handle user logout
   */
  async function handleLogout() {
    await supabase.auth.signOut();
    router.push("/auth/login");
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center" role="status">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-cb-mint border-t-transparent" />
        <span className="sr-only">Loading your files</span>
      </div>
    );
  }

  const actions: { icon: LucideIcon; title: string; desc: string; href: string }[] = [
    { icon: FileText, title: "New client", desc: "Open a funding request", href: `${basePath}/clients/new` },
    { icon: Zap, title: "Fast funding", desc: "One-page form for the call", href: `${basePath}/clients/new/speed` },
    { icon: Users, title: "Prospects", desc: "Your files not yet funded", href: `${basePath}/prospects` },
    { icon: Clock, title: "Pending reviews", desc: "Waiting on you", href: `${basePath}/prospects` },
  ];

  return (
    <div className="container mx-auto space-y-6 px-4 py-8">
      <AdvisorWebsiteTour roleLabel={roleLabel} />

      <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between" id="tour-advisor-welcome">
        <div>
          <h1 className="text-2xl font-semibold text-cb-navy">
            {userData?.first_name ? `${userData.first_name}'s files` : "Your files"}
          </h1>
          <p className="mt-1 text-sm text-slate-600">Clients you own or follow, and what changed on them lately</p>
        </div>
        <button
          type="button"
          onClick={() => (window as unknown as { startAdvisorTour?: () => void }).startAdvisorTour?.()}
          className={`inline-flex w-fit items-center gap-1.5 rounded-lg border border-black/10 bg-white px-3.5 py-2 text-sm font-medium text-cb-navy transition-colors hover:bg-slate-50 ${FOCUS}`}
        >
          <Compass aria-hidden className="h-4 w-4" />
          Website tour
        </button>
      </header>

      <section
        id="tour-advisor-stats"
        aria-label="Your numbers"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-black/5 bg-black/5 lg:grid-cols-4"
      >
        <Stat label="Clients" value={stats.totalClients} note="Owned or followed" />
        <Stat label="In underwriting" value={stats.pendingApplications} note="Submitted or waiting on documents" />
        <Stat label="Approved" value={stats.approvedApplications} note="Fully processed applications" />
        <Stat label="Approval rate" value={`${stats.successRate}%`} note="Of submitted applications" />
      </section>

      <section id="tour-advisor-quick-actions" aria-label="Quick actions" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {actions.map(({ icon: Icon, title, desc, href }, i) => (
          <button
            key={title}
            type="button"
            onClick={() => router.push(href)}
            className={`group flex items-center gap-3 rounded-2xl border p-4 text-left transition-colors ${FOCUS} ${
              i === 0
                ? "border-cb-navy bg-cb-navy text-white hover:bg-cb-navy/90"
                : "border-black/5 bg-white hover:border-black/10 hover:bg-slate-50"
            }`}
          >
            <span
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                i === 0 ? "bg-white/10 text-cb-mint" : "bg-cb-cream text-slate-600"
              }`}
            >
              <Icon aria-hidden className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block text-sm font-medium ${i === 0 ? "text-white" : "text-cb-navy"}`}>{title}</span>
              <span className={`block text-sm ${i === 0 ? "text-white/70" : "text-slate-500"}`}>{desc}</span>
            </span>
            <ChevronRight aria-hidden className={`h-4 w-4 shrink-0 ${i === 0 ? "text-white/60" : "text-slate-400 group-hover:text-cb-navy"}`} />
          </button>
        ))}
      </section>

      <div className="grid gap-6 md:grid-cols-2" id="tour-advisor-activity">
        <section className={CARD}>
          <h2 className="text-base font-semibold text-cb-navy">Recent applications</h2>
          <p className="mt-0.5 text-sm text-slate-500">Latest submissions from your clients</p>
          {recentApps.length > 0 ? (
            <ul className="mt-3 divide-y divide-black/5">
              {recentApps.map((app) => (
                <li key={app.id}>
                  <button
                    type="button"
                    disabled={!app.vault_id}
                    onClick={() => app.vault_id && router.push(`${basePath}/clients/${app.vault_id}`)}
                    className={ROW}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-cb-navy">{app.client_name}</span>
                      <span className="block truncate text-xs text-slate-500">{app.company_name}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      {app.pipeline_status ? (
                        <LoanPipelineBadge currentStatus={app.pipeline_status} />
                      ) : (
                        <span className={`text-xs font-medium ${app.status === "documents_requested" ? "text-amber-700" : "text-slate-600"}`}>
                          {SUBMISSION_LABEL[app.status] ?? app.status}
                        </span>
                      )}
                      <span className="text-xs tabular-nums text-slate-500">{formatDate(app.submitted_at)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 rounded-xl border border-dashed border-black/10 py-10 text-center text-sm text-slate-500">
              No applications yet. Start one with New client
            </p>
          )}
        </section>

        <section className={CARD}>
          <h2 className="text-base font-semibold text-cb-navy">Latest uploads</h2>
          <p className="mt-0.5 text-sm text-slate-500">Documents your clients sent in</p>
          {recentActivity.length > 0 ? (
            <ul className="mt-3 divide-y divide-black/5">
              {recentActivity.map((activity) => (
                <li key={activity.id} className="flex items-start gap-3 py-3">
                  <Upload aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1 text-sm text-slate-600">
                    <span className="font-medium text-cb-navy">{activity.client_name}</span> uploaded{" "}
                    <span className="break-words text-cb-navy">{activity.file_name}</span>
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-slate-500">{formatDate(activity.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 rounded-xl border border-dashed border-black/10 py-10 text-center text-sm text-slate-500">
              No uploads yet
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
