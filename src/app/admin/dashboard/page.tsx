// src/app/admin/dashboard/page.tsx
//
// Server component — fetches operational metrics in parallel and renders
// the admin "command center". All time-bounded KPIs are scoped to a date
// range read from search params; prior-period equivalents power the
// vs-prior deltas on each tile.

import Link from 'next/link'
import { createClient } from '@supabase/supabase-js'
import {
  LayoutDashboard,
  BarChart3,
  Search,
  Database,
  Users,
  LayoutGrid,
  UserCog,
  Zap,
  Handshake,
  ChevronRight,
  type LucideIcon,
} from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { resolve_range, compute_delta, type ResolvedRange } from './_lib/range'
import { compute_funded_amount } from './_lib/funded-amount'
import { group_funded_by_lender, LENDER_NOT_RECORDED, type LenderFundedStat } from './_lib/funded-by-lender'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import { DateRangePicker } from './_components/date-range-picker'
import { AdvisorFilter } from './_components/advisor-filter'
import { FundedSparkline } from './_components/funded-sparkline'

// 30-day activity window for Active / Stale classification. Activity sources
// are document uploads (any role) and pipeline status changes — see the
// last_activity_at computation in load_metrics.
const ACTIVITY_WINDOW_DAYS = 30

export const dynamic = 'force-dynamic'

const supabase_admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
)

const PIPELINE_STAGES = [
  'created',
  'onboarding',
  'documents_requested',
  'documents_received',
  'under_review',
  'lender_matched',
  'consulting_program',
  'funded',
  'declined',
] as const

// Stages that represent live, in-flight work (used for the "Pipeline $" tile
// and the Stale bucket). Funded and declined are terminal — clients in those
// stages aren't part of the in-flight pipeline regardless of activity.
const IN_FLIGHT_STAGES: ReadonlySet<string> = new Set([
  'created',
  'onboarding',
  'documents_requested',
  'documents_received',
  'under_review',
  'lender_matched',
  'consulting_program',
])

const FUNNEL_STAGES = [
  'created',
  'onboarding',
  'documents_requested',
  'documents_received',
  'under_review',
  'lender_matched',
  'consulting_program',
  'funded',
] as const

const STAGE_LABEL: Record<string, string> = {
  created: 'Created',
  onboarding: 'Onboarding',
  documents_requested: 'Docs requested',
  documents_received: 'Docs received',
  under_review: 'In review',
  lender_matched: 'Matched',
  consulting_program: 'Consulting',
  funded: 'Funded',
  declined: 'Declined',
  stale: 'Stale',
}

// Stages shown in the snapshot grid — same as PIPELINE_STAGES plus an
// at-the-end "stale" bucket derived from inactivity rather than status.
const SNAPSHOT_STAGES: ReadonlyArray<string> = [...PIPELINE_STAGES, 'stale']

interface DashboardMetrics {
  // Point-in-time
  total_active: number              // clients with activity in the last ACTIVITY_WINDOW_DAYS
  pending_lender_reviews: number     // distinct clients with at least one lender assignment ready to send
  total_pipeline_amount: number      // sum of capital_requested across in-flight, non-stale clients
  pipeline_counts: Record<string, number>  // includes a synthetic 'stale' key
  avg_days_in_stage: Record<string, number>

  // Range-scoped current period
  funded_amount: number
  funded_count: number
  signups: number

  // Prior-period equivalents (same length, immediately before)
  prior_funded_amount: number
  prior_funded_count: number
  prior_signups: number

  // Funnel — clients created in range, % that ever reached each stage
  funnel: Array<{ stage: string; label: string; count: number; pct_of_top: number; pct_step: number | null }>

  // Daily series of funded $ within range (for sparkline)
  funded_series: Array<{ date: string; amount: number; count: number }>

  // Funded deals in range: rolled up per lender, and listed newest first
  funded_by_lender: LenderFundedStat[]
  funded_deals: Array<{ client_id: string; company_name: string; lender: string; amount: number; funded_at: string }>

  // Time-to-fund stats — in days, for funded events within range
  time_to_fund: { median: number; p90: number; samples: number }

  // Recent + leaderboard scoped to range
  recent_signups: Array<{
    id: string
    client_name: string
    company_name: string
    advisor_name: string | null
    created_at: string
  }>
  advisor_leaderboard: Array<{
    advisor_id: string
    advisor_name: string
    new_clients: number
    funded: number
  }>
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] * (hi - idx) + sorted[hi] * (idx - lo)
}

function date_key(d: Date | string): string {
  const dt = typeof d === 'string' ? new Date(d) : d
  return dt.toISOString().slice(0, 10)
}

async function load_metrics(
  range: ResolvedRange,
  advisor_id: string | null,
): Promise<DashboardMetrics> {
  const now = new Date()
  const range_from = range.from.toISOString()
  const range_to = range.to.toISOString()

  // Build query helpers — same shape with an optional .eq('advisor_id', ...).
  // We filter at the vault level; downstream rows are filtered in-memory once
  // we know which vault ids are in scope, which keeps these queries parallel.
  const vault_query = supabase_admin
    .from('client_data_vault')
    .select('id, user_id, client_name, company_name, capital_requested, advisor_id, advisor_name, created_at')
  if (advisor_id) vault_query.eq('advisor_id', advisor_id)

  const recent_signup_query = supabase_admin
    .from('client_data_vault')
    .select('id, client_name, company_name, advisor_name, created_at')
    .gte('created_at', range_from)
    .lte('created_at', range_to)
    .order('created_at', { ascending: false })
    .limit(8)
  if (advisor_id) recent_signup_query.eq('advisor_id', advisor_id)

  const [
    { data: history_rows },
    { data: vault_rows },
    { data: recent_signup_rows },
    { data: upload_rows },
    { data: pending_review_rows },
    { data: funded_deal_rows },
  ] = await Promise.all([
    // Paged: both of these are past PostgREST's silent 1000-row cap in prod.
    // Read in one request, the newest status rows — the recent funded events —
    // fell off the end and never reached the funded tiles.
    fetchAllRows<{ client_vault_id: string; status: string; created_at: string; funding_deal_id: string | null }>(() =>
      supabase_admin
        .from('loan_status_history')
        .select('client_vault_id, status, created_at, funding_deal_id')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
    ),

    vault_query,
    recent_signup_query,

    // Activity source #1 — every document upload (any role). user_documents is
    // keyed on auth user_id, so we join in-memory via vault.user_id.
    fetchAllRows<{ user_id: string; upload_date: string }>(() =>
      supabase_admin
        .from('user_documents')
        .select('user_id, upload_date')
        .order('id', { ascending: true })
    ),

    // "Awaiting submission" queue — on the file and not yet pushed to the
    // lender. Excludes only lenders an admin REMOVED; there is no approval to
    // wait on, so this counts work UW still has to do rather than anything an
    // admin must action. We pull client_id so we can count DISTINCT files
    // (one file with 3 selected lenders = 1 entry).
    supabase_admin
      .from('client_lender_assignments')
      .select('client_id')
      .eq('decision', 'approved')
      .neq('admin_review', 'rejected')
      .eq('status', 'pending'),

    // The real funded amount per vault, stamped by UW's Loan Funded flow onto
    // funding_deals. Joined to the vault via business_profiles.client_vault_id.
    // compute_funded_amount prefers this over the requested amount.
    supabase_admin
      .from('funding_deals')
      .select('id, funded_amount, lender_funded, funded_at, business_profiles!inner(client_vault_id)'),
  ])

  // Aggregate funded_amount per vault (a vault may have several business deals,
  // and a repeat client several rounds per business). Used for legacy funded
  // events that carry no round id.
  const funded_amount_by_vault = new Map<string, number>()
  // Per-round amounts, so a repeat client's rounds are counted as the separate
  // fundings they are instead of collapsing into one vault-sized event.
  const funded_amount_by_deal = new Map<string, number>()
  // Who funded each round — and, for legacy funded events that carry no round
  // id, the lender of the vault's most recently funded round.
  const lender_by_deal = new Map<string, string>()
  const lender_by_vault = new Map<string, { lender: string; funded_at: string }>()
  for (const d of funded_deal_rows ?? []) {
    const vault_id = (d as any).business_profiles?.client_vault_id as string | null
    const funded = d as { id: string; lender_funded: string | null; funded_at: string | null }
    const lender = funded.lender_funded?.trim()
    const funded_at = funded.funded_at
    if (lender && funded_at) {
      lender_by_deal.set(funded.id, lender)
      const prev = vault_id ? lender_by_vault.get(vault_id) : undefined
      if (vault_id && (!prev || prev.funded_at < funded_at)) lender_by_vault.set(vault_id, { lender, funded_at })
    }
    const amount = Number((d as any).funded_amount)
    if (!vault_id || !Number.isFinite(amount)) continue
    funded_amount_by_vault.set(vault_id, (funded_amount_by_vault.get(vault_id) ?? 0) + amount)
    const deal_id = (d as any).id as string | null
    if (deal_id) funded_amount_by_deal.set(deal_id, amount)
  }

  // ─── Index helpers ─────────────────────────────────────────────────────
  const vault_by_id = new Map<string, any>()
  const user_to_vault = new Map<string, string>()
  for (const v of vault_rows ?? []) {
    vault_by_id.set(v.id, v)
    if (v.user_id) user_to_vault.set(v.user_id, v.id)
  }

  // When an advisor filter is applied, vault_rows is already scoped — drop any
  // history / activity / lender-review row whose vault isn't in scope.
  const in_scope = (vault_id: string) => vault_by_id.has(vault_id)

  const history_by_client = new Map<string, Array<{ status: string; created_at: string }>>()
  for (const r of history_rows ?? []) {
    if (advisor_id && !in_scope(r.client_vault_id)) continue
    const arr = history_by_client.get(r.client_vault_id) ?? []
    arr.push({ status: r.status, created_at: r.created_at })
    history_by_client.set(r.client_vault_id, arr)
  }

  // Latest status per client (point-in-time pipeline snapshot)
  const latest_by_client = new Map<string, { status: string; created_at: string }>()
  for (const [id, arr] of history_by_client) {
    latest_by_client.set(id, arr[arr.length - 1])
  }

  // ─── last_activity_at per vault ────────────────────────────────────────
  // Seed with vault creation timestamp, then take the max over: pipeline status
  // changes (loan_status_history) and document uploads (user_documents). These
  // are the two signals the user wants for Active / Stale classification —
  // logins and internal notes are intentionally excluded.
  const activity_by_vault = new Map<string, number>()
  for (const v of vault_rows ?? []) {
    activity_by_vault.set(v.id, new Date(v.created_at).getTime())
  }
  for (const r of history_rows ?? []) {
    if (advisor_id && !in_scope(r.client_vault_id)) continue
    const ts = new Date(r.created_at).getTime()
    const cur = activity_by_vault.get(r.client_vault_id) ?? 0
    if (ts > cur) activity_by_vault.set(r.client_vault_id, ts)
  }
  for (const u of upload_rows ?? []) {
    const vid = user_to_vault.get(u.user_id)
    if (!vid) continue
    const ts = new Date(u.upload_date).getTime()
    const cur = activity_by_vault.get(vid) ?? 0
    if (ts > cur) activity_by_vault.set(vid, ts)
  }

  const stale_threshold_ms = now.getTime() - ACTIVITY_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const is_stale = (vault_id: string, stage: string): boolean => {
    if (stage === 'funded' || stage === 'declined') return false
    const last = activity_by_vault.get(vault_id) ?? 0
    return last < stale_threshold_ms
  }

  // ─── Pipeline by stage (point-in-time snapshot) ────────────────────────
  // The synthetic 'stale' bucket pulls clients OUT of their underlying stage so
  // the column counts sum to the total in-scope vault count without double-
  // counting. Funded / declined are terminal and never go stale.
  const pipeline_counts: Record<string, number> = {}
  SNAPSHOT_STAGES.forEach((s) => (pipeline_counts[s] = 0))
  const days_sum: Record<string, number> = {}
  const days_count: Record<string, number> = {}
  SNAPSHOT_STAGES.forEach((s) => { days_sum[s] = 0; days_count[s] = 0 })

  for (const v of vault_rows ?? []) {
    const latest = latest_by_client.get(v.id)
    const stage = latest?.status ?? 'created'
    const bucket = is_stale(v.id, stage) ? 'stale' : stage
    pipeline_counts[bucket] = (pipeline_counts[bucket] ?? 0) + 1
    if (latest?.created_at) {
      const days = (now.getTime() - new Date(latest.created_at).getTime()) / (1000 * 60 * 60 * 24)
      days_sum[bucket] += days
      days_count[bucket] += 1
    }
  }
  const avg_days_in_stage: Record<string, number> = {}
  SNAPSHOT_STAGES.forEach((s) => {
    avg_days_in_stage[s] = days_count[s] > 0 ? days_sum[s] / days_count[s] : 0
  })

  // ─── Top-level point-in-time tiles ─────────────────────────────────────
  let total_active = 0
  let total_pipeline_amount = 0
  for (const v of vault_rows ?? []) {
    const last = activity_by_vault.get(v.id) ?? 0
    if (last >= stale_threshold_ms) total_active += 1

    const latest = latest_by_client.get(v.id)
    const stage = latest?.status ?? 'created'
    if (IN_FLIGHT_STAGES.has(stage) && !is_stale(v.id, stage)) {
      total_pipeline_amount += Number(v.capital_requested) || 0
    }
  }

  // "Ready to send to lender UW" — distinct clients across pending_review_rows,
  // intersected with vault scope when advisor filter is on.
  const pending_clients = new Set<string>()
  for (const r of pending_review_rows ?? []) {
    if (advisor_id && !in_scope(r.client_id)) continue
    pending_clients.add(r.client_id)
  }
  const pending_lender_reviews = pending_clients.size

  // ─── Funded events (current + prior period) ────────────────────────────
  const range_from_ms = range.from.getTime()
  const range_to_ms = range.to.getTime()
  const prev_from_ms = range.prev_from.getTime()
  const prev_to_ms = range.prev_to.getTime()

  // Dedupe per funding ROUND, not per client. A repeat client who funds twice
  // in the period is two funded events for two amounts — collapsing them to one
  // vault-sized event was what made repeat business invisible on this tile.
  // Legacy rows carry no round id and fall back to per-vault dedupe, exactly as
  // before. Duplicate funded rows for the same round (e.g. kanban re-drags into
  // the Funded column) still collapse; history_rows is ordered ascending, so
  // Map.set keeps the latest transition per key.
  const latest_funded_in_range = new Map<string, { ts: number; amount: number; client_id: string }>()
  const latest_funded_in_prior = new Map<string, { ts: number; amount: number; client_id: string }>()

  for (const r of history_rows ?? []) {
    if (r.status !== 'funded') continue
    if (advisor_id && !in_scope(r.client_vault_id)) continue
    const ts = new Date(r.created_at).getTime()
    const v = vault_by_id.get(r.client_vault_id)
    const deal_id = (r as any).funding_deal_id as string | null
    // Source of truth for "how much was funded" lives in compute_funded_amount
    // — prefers the funded_amount stamped on funding_deals, falling back to
    // vault.capital_requested for deals funded before that column was written.
    // A round-stamped event uses THAT round's amount; an unstamped legacy event
    // still uses the vault total.
    const amount = compute_funded_amount({
      vault: v,
      funding_deal_amount:
        (deal_id ? funded_amount_by_deal.get(deal_id) : undefined) ??
        funded_amount_by_vault.get(r.client_vault_id) ??
        null,
    })

    const key = deal_id ?? r.client_vault_id
    if (ts >= range_from_ms && ts <= range_to_ms) {
      latest_funded_in_range.set(key, { ts, amount, client_id: r.client_vault_id })
    } else if (ts >= prev_from_ms && ts < prev_to_ms) {
      latest_funded_in_prior.set(key, { ts, amount, client_id: r.client_vault_id })
    }
  }

  let funded_amount = 0
  const funded_count = latest_funded_in_range.size
  const funded_in_range: Array<{ client_id: string; ts: number; amount: number; lender: string | null }> = []
  // Keyed by round, so the entry carries the vault id explicitly rather than
  // relying on the map key being one. A key that is a round id resolves its own
  // lender; a legacy per-vault key falls back to that vault's latest funder.
  for (const [key, { ts, amount, client_id }] of latest_funded_in_range) {
    funded_amount += amount
    const lender = lender_by_deal.get(key) ?? lender_by_vault.get(client_id)?.lender ?? null
    funded_in_range.push({ client_id, ts, amount, lender })
  }
  // Built from the same events as the "Funded in range" tile, so the per-lender
  // totals always add up to it.
  const funded_by_lender = group_funded_by_lender(funded_in_range)
  const funded_deals = funded_in_range
    .map((f) => ({
      client_id: f.client_id,
      company_name: (vault_by_id.get(f.client_id)?.company_name || vault_by_id.get(f.client_id)?.client_name || 'Unknown') as string,
      lender: f.lender || LENDER_NOT_RECORDED,
      amount: f.amount,
      funded_at: new Date(f.ts).toISOString(),
    }))
    .sort((a, b) => b.funded_at.localeCompare(a.funded_at))

  let prior_funded_amount = 0
  const prior_funded_count = latest_funded_in_prior.size
  for (const { amount } of latest_funded_in_prior.values()) {
    prior_funded_amount += amount
  }

  // ─── Signups (current + prior period) ──────────────────────────────────
  let signups = 0
  let prior_signups = 0
  for (const v of vault_rows ?? []) {
    const ts = new Date(v.created_at).getTime()
    if (ts >= range_from_ms && ts <= range_to_ms) signups += 1
    else if (ts >= prev_from_ms && ts < prev_to_ms) prior_signups += 1
  }

  // ─── Funnel — of clients created in range, who reached each stage ──────
  const cohort_ids = new Set(
    (vault_rows ?? [])
      .filter((v: any) => {
        const ts = new Date(v.created_at).getTime()
        return ts >= range_from_ms && ts <= range_to_ms
      })
      .map((v: any) => v.id)
  )

  const reached_by_stage: Record<string, Set<string>> = {}
  FUNNEL_STAGES.forEach((s) => (reached_by_stage[s] = new Set<string>()))
  // Created cohort always "reached" the created stage by definition.
  cohort_ids.forEach((id) => reached_by_stage['created'].add(id))

  for (const cid of cohort_ids) {
    const arr = history_by_client.get(cid) ?? []
    for (const h of arr) {
      if (FUNNEL_STAGES.includes(h.status as any)) {
        reached_by_stage[h.status].add(cid)
      }
    }
  }

  const top_count = reached_by_stage['created'].size
  let prev_count: number | null = null
  const funnel = FUNNEL_STAGES.map((s) => {
    const count = reached_by_stage[s].size
    const pct_of_top = top_count > 0 ? (count / top_count) * 100 : 0
    const pct_step = prev_count === null ? null : (prev_count > 0 ? (count / prev_count) * 100 : 0)
    prev_count = count
    return {
      stage: s,
      label: STAGE_LABEL[s],
      count,
      pct_of_top,
      pct_step,
    }
  })

  // ─── Funded daily series ───────────────────────────────────────────────
  const series_map = new Map<string, { amount: number; count: number }>()
  // Pre-fill keys for every day in range so the chart doesn't have gaps.
  for (let t = range_from_ms; t <= range_to_ms; t += 24 * 60 * 60 * 1000) {
    series_map.set(date_key(new Date(t)), { amount: 0, count: 0 })
  }
  for (const f of funded_in_range) {
    const key = date_key(new Date(f.ts))
    const cur = series_map.get(key) ?? { amount: 0, count: 0 }
    cur.amount += f.amount
    cur.count += 1
    series_map.set(key, cur)
  }
  const funded_series = Array.from(series_map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, v]) => ({ date, amount: v.amount, count: v.count })) // YYYY-MM-DD; the chart formats it

  // ─── Time-to-fund (days from vault creation to funded event in range) ──
  const ttf_days: number[] = []
  for (const f of funded_in_range) {
    const v = vault_by_id.get(f.client_id)
    if (!v?.created_at) continue
    const days = (f.ts - new Date(v.created_at).getTime()) / (1000 * 60 * 60 * 24)
    if (days >= 0) ttf_days.push(days)
  }
  ttf_days.sort((a, b) => a - b)
  const time_to_fund = {
    median: percentile(ttf_days, 0.5),
    p90: percentile(ttf_days, 0.9),
    samples: ttf_days.length,
  }

  // ─── Advisor leaderboard scoped to range ───────────────────────────────
  const advisor_map = new Map<
    string,
    { advisor_id: string; advisor_name: string; new_clients: number; funded: number }
  >()
  for (const v of vault_rows ?? []) {
    if (!v.advisor_id) continue
    const ts = new Date(v.created_at).getTime()
    if (ts < range_from_ms || ts > range_to_ms) continue
    const existing = advisor_map.get(v.advisor_id)
    if (existing) existing.new_clients += 1
    else advisor_map.set(v.advisor_id, {
      advisor_id: v.advisor_id,
      advisor_name: v.advisor_name || 'Unknown',
      new_clients: 1,
      funded: 0,
    })
  }
  const funded_in_range_ids = new Set(funded_in_range.map((f) => f.client_id))
  for (const v of vault_rows ?? []) {
    if (!v.advisor_id || !funded_in_range_ids.has(v.id)) continue
    const existing = advisor_map.get(v.advisor_id)
    if (existing) existing.funded += 1
    else advisor_map.set(v.advisor_id, {
      advisor_id: v.advisor_id,
      advisor_name: v.advisor_name || 'Unknown',
      new_clients: 0,
      funded: 1,
    })
  }
  const advisor_leaderboard = Array.from(advisor_map.values())
    .sort((a, b) => (b.new_clients + b.funded) - (a.new_clients + a.funded))
    .slice(0, 5)

  return {
    total_active,
    pending_lender_reviews,
    total_pipeline_amount,
    pipeline_counts,
    avg_days_in_stage,
    funded_amount,
    funded_count,
    signups,
    prior_funded_amount,
    prior_funded_count,
    prior_signups,
    funnel,
    funded_series,
    funded_by_lender,
    funded_deals,
    time_to_fund,
    recent_signups: (recent_signup_rows ?? []) as DashboardMetrics['recent_signups'],
    advisor_leaderboard,
  }
}

// ─── Tool links ───────────────────────────────────────────────────────────
type ToolLink = { label: string; desc: string; href: string; icon: LucideIcon }

const uwTools: ToolLink[] = [
  { label: 'Review queue', desc: 'Files submitted for underwriting', href: '/admin/uw/dashboard', icon: LayoutDashboard },
  { label: 'Bank analysis', desc: 'Bank statement analysis on client accounts', href: '/admin/uw/bank-analysis', icon: BarChart3 },
  { label: 'Lender match', desc: 'Match client profiles against lender programs', href: '/admin/uw/lender-match', icon: Search },
  { label: 'Lender database', desc: 'Lender guidelines and programs', href: '/admin/uw/lender-guidelines', icon: Database },
]
const advisorTools: ToolLink[] = [
  { label: 'Pipeline', desc: 'Kanban board of every deal by stage', href: '/admin/pipeline', icon: LayoutGrid },
  { label: 'Prospects', desc: 'Files not yet funded', href: '/admin/prospects', icon: Users },
  { label: 'Clients', desc: 'Funded customer book', href: '/admin/clients', icon: Users },
  { label: 'New funding', desc: 'Open a new client vault', href: '/admin/clients/new', icon: UserCog },
  { label: 'Fast funding', desc: 'Create a client on the call and send the signing link', href: '/admin/clients/new/speed', icon: Zap },
  { label: 'Referral partners', desc: 'Partner links, portal access and commission terms', href: '/admin/referral-partners', icon: Handshake },
]

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2'
const CARD = 'rounded-2xl border border-black/5 bg-white p-5 sm:p-6'
const LINK = `rounded text-sm font-medium text-cb-navy underline decoration-black/20 underline-offset-4 transition-colors hover:decoration-cb-navy ${FOCUS}`
const ROW_LINK = `-mx-2 block rounded-lg px-2 py-3 transition-colors hover:bg-cb-cream ${FOCUS}`

function ToolList({ title, tools }: { title: string; tools: ToolLink[] }) {
  return (
    <section className={CARD}>
      <h2 className="text-base font-semibold text-cb-navy">{title}</h2>
      <ul className="mt-2 divide-y divide-black/5">
        {tools.map(({ label, desc, href, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className={`group flex items-center gap-3 ${ROW_LINK}`}>
              <Icon aria-hidden className="h-4 w-4 shrink-0 text-slate-500" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-cb-navy">{label}</span>
                <span className="block truncate text-sm text-slate-500">{desc}</span>
              </span>
              <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover:text-cb-navy" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SectionHead({ title, sub, action }: { title: string; sub?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-4">
      <div>
        <h2 className="text-base font-semibold text-cb-navy">{title}</h2>
        {sub && <p className="mt-0.5 text-sm text-slate-500">{sub}</p>}
      </div>
      {action}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-slate-500">{children}</p>
}

const fmt_money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`
const fmt_compact_money = (v: number) => {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000) return `$${(v / 1_000).toFixed(1)}K`
  return `$${Math.round(v)}`
}
const fmt_date = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface PageProps {
  searchParams: Promise<{ range?: string; from?: string; to?: string; advisor?: string }>
}

export default async function AdminDashboardPage({ searchParams }: PageProps) {
  const params = await searchParams
  const range = resolve_range(params)
  const advisor_id = params.advisor && params.advisor.length > 0 ? params.advisor : null

  const [m, advisors_list] = await Promise.all([
    load_metrics(range, advisor_id),
    supabase_admin
      .from('advisors')
      .select('id, first_name, last_name')
      .eq('is_active', true)
      // Internal staff only — external partner advisors don't belong in the
      // company-wide advisor filter or the leaderboard it drives.
      .is('is_external', false)
      .order('first_name', { ascending: true }),
  ])

  const advisor_options = (advisors_list.data ?? []).map((a) => ({
    id: a.id as string,
    name: `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim() || 'Unknown',
  }))
  const selected_advisor = advisor_id ? advisor_options.find((a) => a.id === advisor_id) : null

  const funded_delta = compute_delta(m.funded_amount, m.prior_funded_amount)
  const signups_delta = compute_delta(m.signups, m.prior_signups)
  const prior_label = `previous ${plural(range.days, 'day')}`

  // Live stages get bars; the end states and the derived stale bucket are
  // counts, so "190 declined" can't dwarf the work that's actually moving.
  const live_stages = PIPELINE_STAGES.filter((s) => IN_FLIGHT_STAGES.has(s))
  const max_live = Math.max(1, ...live_stages.map((s) => m.pipeline_counts[s] ?? 0))
  const live_total = live_stages.reduce((sum, s) => sum + (m.pipeline_counts[s] ?? 0), 0)
  const funnel_top = m.funnel[0]?.count ?? 0

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-cb-navy">Overview</h1>
          <p className="mt-1 text-sm text-slate-600">
            {range.label} for {selected_advisor ? selected_advisor.name : 'all advisors'}, compared with the {prior_label}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AdvisorFilter advisors={advisor_options} />
          <DateRangePicker />
        </div>
      </header>

      {/* Headline numbers: one strip, money first. */}
      <section aria-label="Key numbers" className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-black/5 bg-black/5 lg:grid-cols-5">
        <Stat
          label="Funded"
          value={fmt_compact_money(m.funded_amount)}
          money
          note={plural(m.funded_count, 'deal')}
          delta={funded_delta}
          prior_label={prior_label}
        />
        <Stat label="Pipeline" value={fmt_compact_money(m.total_pipeline_amount)} note="Requested on live files" />
        <Stat label="Active deals" value={String(m.total_active)} note={`Activity in the last ${ACTIVITY_WINDOW_DAYS} days`} />
        {/* Files with lenders selected and not yet pushed out. It never was a
            review queue, and there is no admin review left to wait on. This is
            UW's queue to work, not an admin alarm. */}
        <Stat
          label="Awaiting submission"
          value={String(m.pending_lender_reviews)}
          note={m.pending_lender_reviews > 0 ? 'Lenders chosen, not sent yet' : 'All caught up'}
        />
        <Stat label="New signups" value={String(m.signups)} delta={signups_delta} prior_label={prior_label} />
      </section>

      {/* The moment: how the period's funding built up. */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className={`${CARD} lg:col-span-2`}>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-cb-navy">Funded</h2>
              <p className="mt-1 font-headline text-4xl font-semibold tabular-nums text-cb-emerald700">
                {fmt_money(m.funded_amount)}
              </p>
            </div>
            <p className="text-sm tabular-nums text-slate-500">
              {plural(m.funded_count, 'deal')} · {range.label.toLowerCase()}
            </p>
          </div>
          <FundedSparkline data={m.funded_series} />
        </section>

        <section className={CARD}>
          <SectionHead title="Time to fund" sub={`From file created to funded, ${plural(m.time_to_fund.samples, 'deal')}`} />
          {m.time_to_fund.samples === 0 ? (
            <Empty>No deals funded in this range</Empty>
          ) : (
            <dl className="grid grid-cols-2 gap-4">
              <div>
                <dt className="text-sm text-slate-600">Median</dt>
                <dd className="mt-1 font-headline text-3xl font-semibold tabular-nums text-cb-navy">
                  {m.time_to_fund.median.toFixed(0)}
                  <span className="ml-1 text-base font-normal text-slate-500">days</span>
                </dd>
              </div>
              <div>
                <dt className="text-sm text-slate-600">Slowest 10%</dt>
                <dd className="mt-1 font-headline text-3xl font-semibold tabular-nums text-cb-navy">
                  {m.time_to_fund.p90.toFixed(0)}
                  <span className="ml-1 text-base font-normal text-slate-500">days</span>
                </dd>
              </div>
            </dl>
          )}

          <div className="mt-6 border-t border-black/5 pt-5">
            <h3 className="text-sm font-medium text-cb-navy">By lender</h3>
            {m.funded_by_lender.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">No lenders yet</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {m.funded_by_lender.map((l) => (
                  <li key={l.lender}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="truncate text-cb-navy">{l.lender}</span>
                      <span className="shrink-0 font-medium tabular-nums text-cb-emerald700">{fmt_money(l.amount)}</span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-cb-mint" style={{ width: `${Math.max(l.share * 100, 2)}%` }} />
                    </div>
                    <p className="mt-1 text-xs tabular-nums text-slate-500">
                      {plural(l.deals, 'deal')}, {(l.share * 100).toFixed(0)}% of funded, avg {fmt_compact_money(l.amount / l.deals)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className={CARD}>
          <SectionHead
            title="Pipeline now"
            sub={`${plural(live_total, 'live file')}, with average days in each stage`}
            action={<Link href="/admin/advisor/pipeline" className={LINK}>Open pipeline</Link>}
          />
          <ul className="space-y-2.5">
            {live_stages.map((stage) => {
              const count = m.pipeline_counts[stage] ?? 0
              const avg = m.avg_days_in_stage[stage] ?? 0
              return (
                <li key={stage} className="grid grid-cols-[7.5rem_1fr_2.5rem_3.5rem] items-center gap-3 text-sm">
                  <span className="text-slate-600">{STAGE_LABEL[stage]}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <span
                      className="block h-full rounded-full bg-cb-navy"
                      style={{ width: `${count > 0 ? Math.max((count / max_live) * 100, 3) : 0}%` }}
                    />
                  </span>
                  <span className="text-right font-medium tabular-nums text-cb-navy">{count}</span>
                  <span className="text-right text-xs tabular-nums text-slate-500">{avg > 0 ? `${avg.toFixed(0)}d avg` : ''}</span>
                </li>
              )
            })}
          </ul>
          <dl className="mt-5 grid grid-cols-3 gap-4 border-t border-black/5 pt-4 text-sm">
            {(['funded', 'declined', 'stale'] as const).map((s) => (
              <div key={s}>
                <dt className="text-slate-600">{s === 'stale' ? 'Stale' : STAGE_LABEL[s]}</dt>
                <dd
                  className={`mt-0.5 font-headline text-xl font-semibold tabular-nums ${
                    s === 'funded' ? 'text-cb-emerald700' : s === 'stale' && (m.pipeline_counts.stale ?? 0) > 0 ? 'text-amber-700' : 'text-cb-navy'
                  }`}
                >
                  {m.pipeline_counts[s] ?? 0}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-slate-500">Stale means a live file with no activity in {ACTIVITY_WINDOW_DAYS} days</p>
        </section>

        <section className={CARD}>
          <SectionHead
            title="Conversion"
            sub={`Of ${plural(funnel_top, 'client')} created in range, how many reached each stage`}
          />
          {funnel_top === 0 ? (
            <Empty>No clients created in this range</Empty>
          ) : (
            <ul className="space-y-2.5">
              {m.funnel.map((f) => (
                <li
                  key={f.stage}
                  className="grid grid-cols-[7.5rem_1fr_2.5rem_3.5rem] items-center gap-3 text-sm"
                  title={f.pct_step !== null ? `${f.pct_step.toFixed(0)}% from the previous stage` : undefined}
                >
                  <span className="text-slate-600">{f.label}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <span
                      className={`block h-full rounded-full ${f.stage === 'funded' ? 'bg-cb-mint' : 'bg-slate-400'}`}
                      style={{ width: `${f.count > 0 ? Math.max(f.pct_of_top, 3) : 0}%` }}
                    />
                  </span>
                  <span className="text-right font-medium tabular-nums text-cb-navy">{f.count}</span>
                  <span className="text-right text-xs tabular-nums text-slate-500">{f.pct_of_top.toFixed(0)}%</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className={CARD}>
          <SectionHead title="Funded deals" action={<Link href="/admin/clients" className={LINK}>Funded book</Link>} />
          {m.funded_deals.length === 0 ? (
            <Empty>No deals funded in this range</Empty>
          ) : (
            <ul className="max-h-96 divide-y divide-black/5 -mx-2 overflow-y-auto overflow-x-hidden px-2">
              {m.funded_deals.map((d) => (
                <li key={`${d.client_id}:${d.funded_at}`}>
                  <Link href={`/admin/clients/${d.client_id}`} className={`flex items-center justify-between gap-3 ${ROW_LINK}`}>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-cb-navy">{d.company_name}</span>
                      <span className="block truncate text-xs text-slate-500">{d.lender}, {fmt_date(d.funded_at)}</span>
                    </span>
                    <span className="shrink-0 text-sm font-medium tabular-nums text-cb-emerald700">{fmt_money(d.amount)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={CARD}>
          <SectionHead title="Recent signups" action={<Link href="/admin/prospects" className={LINK}>All prospects</Link>} />
          {m.recent_signups.length === 0 ? (
            <Empty>No signups in this range</Empty>
          ) : (
            <ul className="divide-y divide-black/5">
              {m.recent_signups.map((c) => (
                <li key={c.id}>
                  <Link href={`/admin/clients/${c.id}`} className={`flex items-center justify-between gap-3 ${ROW_LINK}`}>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-cb-navy">{c.client_name}</span>
                      <span className="block truncate text-xs text-slate-500">
                        {c.company_name}
                        {c.advisor_name && c.advisor_name !== 'Unknown' && <>, {c.advisor_name}</>}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-slate-500">
                      {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={CARD}>
          <SectionHead title="Advisors" sub={`Top 5 by new files and funded, ${range.label.toLowerCase()}`} />
          {m.advisor_leaderboard.length === 0 ? (
            <Empty>No advisor activity in this range</Empty>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-slate-500">
                  <th scope="col" className="pb-2 text-left font-medium">Advisor</th>
                  <th scope="col" className="w-14 pb-2 text-right font-medium">New</th>
                  <th scope="col" className="w-16 pb-2 text-right font-medium">Funded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {m.advisor_leaderboard.map((a, idx) => (
                  <tr key={a.advisor_id}>
                    <td className="py-2.5">
                      <span className="mr-3 inline-block w-3 tabular-nums text-slate-400">{idx + 1}</span>
                      <span className="text-cb-navy">{a.advisor_name}</span>
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-cb-navy">{a.new_clients}</td>
                    <td className={`py-2.5 text-right tabular-nums ${a.funded > 0 ? 'font-medium text-cb-emerald700' : 'text-slate-400'}`}>
                      {a.funded}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ToolList title="Underwriting" tools={uwTools} />
        <ToolList title="Advisor tools" tools={advisorTools} />
      </div>
    </div>
  )
}

function Stat({
  label,
  value,
  note,
  money,
  delta,
  prior_label,
}: {
  label: string
  value: string
  note?: string
  money?: boolean
  delta?: { abs: number; pct: number | null }
  prior_label?: string
}) {
  let change: React.ReactNode = null
  if (delta) {
    const tone = delta.abs > 0 ? 'text-cb-emerald700' : delta.abs < 0 ? 'text-red-700' : 'text-slate-500'
    const text =
      delta.pct === null
        ? `${delta.abs > 0 ? '+' : ''}${delta.abs} vs ${prior_label}`
        : delta.abs === 0
          ? `Same as ${prior_label}`
          : `${delta.pct > 0 ? '+' : ''}${delta.pct.toFixed(0)}% vs ${prior_label}`
    change = <p className={`mt-1 text-xs tabular-nums ${tone}`}>{text}</p>
  }
  return (
    <div className={`bg-white p-5 ${money ? 'col-span-2 lg:col-span-1' : ''}`}>
      <p className="text-sm text-slate-600">{label}</p>
      <p className={`mt-1 font-headline text-3xl font-semibold tabular-nums ${money ? 'text-cb-emerald700' : 'text-cb-navy'}`}>
        {value}
      </p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      {change}
    </div>
  )
}
