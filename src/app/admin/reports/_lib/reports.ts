// src/app/admin/reports/_lib/reports.ts
//
// Pure computation behind /admin/reports. The page loads the rows; everything
// here is a function of those rows, the date range and "now", so it is testable.

import { compute_funded_amount } from '../../dashboard/_lib/funded-amount'
import { isClientScopedDoc } from '@/lib/document-scope'
import { LENDER_DOCUMENTATION_DOC_CODE } from '@/lib/document-groups'
import { formatLeadSource } from '@/lib/lead-source'

export const IDLE_DAYS = 30          // same window as Overview's "stale"
export const STUCK_STAGE_DAYS = 14   // live file sitting in one stage this long
export const LENDER_WAIT_DAYS = 5    // submitted, no answer from the lender
export const DOCS_OWED_DAYS = 7      // document requested, nothing uploaded

const DAY = 24 * 60 * 60 * 1000
const TERMINAL = new Set(['funded', 'declined'])

export interface VaultRow {
  id: string
  user_id: string | null
  client_name: string | null
  company_name: string | null
  advisor_id: string | null
  advisor_name: string | null
  created_at: string
  capital_requested: number | string | null
  referral_partner_id: string | null
  affiliate_lead_id: string | null
  iso_partner_id: string | null
  lead_source: string | null
  lead_source_detail: string | null
}
export interface AdvisorRow {
  id: string
  first_name: string | null
  last_name: string | null
  is_external: boolean | null
  external_advisor_id: string | null
  referral_partner_id: string | null
}
export interface HistoryRow { client_vault_id: string; status: string; created_at: string; funding_deal_id: string | null }
export interface DealRow { id: string; funded_amount: number | string | null; client_vault_id: string | null }
export interface AssignmentRow {
  client_id: string
  lender_name: string
  status: string
  admin_review: string | null
  submitted_at: string | null
  responded_at: string | null
}
export interface RequestRow { user_id: string; business_profile_id: string | null; requested_at: string | null; requested_via: string | null; code: string | null }
export interface UploadRow { user_id: string; doc_code: string | null; category: string | null; status: string | null; business_profile_id: string | null; upload_date: string | null }

export interface ReportInput {
  vaults: VaultRow[]
  advisors: AdvisorRow[]
  history: HistoryRow[]
  deals: DealRow[]
  assignments: AssignmentRow[]
  requests: RequestRow[]
  uploads: UploadRow[]
}

export const NO_LEAD_SOURCE = 'No source recorded'

const days_between = (from_ms: number, to_ms: number) => (to_ms - from_ms) / DAY

export function median(values: number[]): number | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// The report row a file counts under. The source staff recorded wins; social
// media splits by platform, "Other" does not split by its typed text. Files
// without one (created before the field existed, and ISO / Partner+ files,
// which no form asks) fall back to what their links imply, most specific first:
// a file a Partner+ advisor opened is theirs even if a referral partner is
// named on it.
export function lead_source(v: VaultRow, advisor: AdvisorRow | undefined): string {
  if (v.lead_source) return formatLeadSource(v.lead_source, v.lead_source === 'social_media' ? v.lead_source_detail : null)
  if (v.iso_partner_id) return 'ISO partners'
  if (advisor?.external_advisor_id) return 'Partner+'
  if (v.referral_partner_id || advisor?.referral_partner_id) return formatLeadSource('referral_partner', null)
  if (v.affiliate_lead_id) return 'Affiliates'
  return NO_LEAD_SOURCE
}

export function compute_reports(input: ReportInput, range: { from: Date; to: Date }, now: Date) {
  const now_ms = now.getTime()
  const from_ms = range.from.getTime()
  const to_ms = range.to.getTime()
  const in_range = (iso: string | null) => {
    if (!iso) return false
    const t = new Date(iso).getTime()
    return t >= from_ms && t <= to_ms
  }

  const vault_by_id = new Map(input.vaults.map((v) => [v.id, v]))
  const vault_by_user = new Map(input.vaults.filter((v) => v.user_id).map((v) => [v.user_id!, v]))
  const advisor_by_id = new Map(input.advisors.map((a) => [a.id, a]))
  const advisor_name = (v: VaultRow) => {
    const a = v.advisor_id ? advisor_by_id.get(v.advisor_id) : undefined
    return (a && `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim()) || v.advisor_name || 'Unassigned'
  }
  const file_name = (v: VaultRow) => v.company_name || v.client_name || 'Unknown'

  // ─── Status + activity per file (history is in time order) ─────────────
  const latest = new Map<string, { status: string; at: number }>()
  const activity = new Map<string, number>(input.vaults.map((v) => [v.id, new Date(v.created_at).getTime()]))
  for (const h of input.history) {
    if (!vault_by_id.has(h.client_vault_id)) continue
    const at = new Date(h.created_at).getTime()
    latest.set(h.client_vault_id, { status: h.status, at })
    if (at > (activity.get(h.client_vault_id) ?? 0)) activity.set(h.client_vault_id, at)
  }
  for (const u of input.uploads) {
    const v = vault_by_user.get(u.user_id)
    if (!v || !u.upload_date) continue
    const at = new Date(u.upload_date).getTime()
    if (at > (activity.get(v.id) ?? 0)) activity.set(v.id, at)
  }
  const stage_of = (v: VaultRow) => latest.get(v.id)?.status ?? 'created'
  const is_live = (v: VaultRow) => !TERMINAL.has(stage_of(v))
  const is_idle = (v: VaultRow) => is_live(v) && (activity.get(v.id) ?? 0) < now_ms - IDLE_DAYS * DAY

  // ─── Funded events in range, one per round (same rule as Overview) ─────
  const amount_by_deal = new Map<string, number>()
  const amount_by_vault = new Map<string, number>()
  for (const d of input.deals) {
    const amount = Number(d.funded_amount)
    if (!d.client_vault_id || d.funded_amount == null || !Number.isFinite(amount)) continue
    amount_by_deal.set(d.id, amount)
    amount_by_vault.set(d.client_vault_id, (amount_by_vault.get(d.client_vault_id) ?? 0) + amount)
  }
  const funded = new Map<string, { vault_id: string; at: number; amount: number }>()
  const declined_in_range = new Set<string>()
  const sent_to_uw_in_range = new Set<string>()
  for (const h of input.history) {
    const v = vault_by_id.get(h.client_vault_id)
    if (!v || !in_range(h.created_at)) continue
    if (h.status === 'declined') declined_in_range.add(v.id)
    if (h.status === 'under_review') sent_to_uw_in_range.add(v.id)
    if (h.status !== 'funded') continue
    const amount = compute_funded_amount({
      vault: v,
      funding_deal_amount: (h.funding_deal_id ? amount_by_deal.get(h.funding_deal_id) : undefined) ?? amount_by_vault.get(v.id) ?? null,
    })
    funded.set(h.funding_deal_id ?? v.id, { vault_id: v.id, at: new Date(h.created_at).getTime(), amount })
  }

  // ─── 1. Advisor performance ────────────────────────────────────────────
  type AdvisorStat = {
    advisor_id: string; name: string; live: number; idle: number; new_files: number
    sent_to_uw: number; funded: number; funded_amount: number; declined: number; days_to_fund: number[]
  }
  const by_advisor = new Map<string, AdvisorStat>()
  const stat_for = (v: VaultRow): AdvisorStat | null => {
    const a = v.advisor_id ? advisor_by_id.get(v.advisor_id) : undefined
    if (!a || a.is_external) return null // internal staff only, like Overview's filter
    let s = by_advisor.get(a.id)
    if (!s) {
      s = { advisor_id: a.id, name: advisor_name(v), live: 0, idle: 0, new_files: 0, sent_to_uw: 0, funded: 0, funded_amount: 0, declined: 0, days_to_fund: [] }
      by_advisor.set(a.id, s)
    }
    return s
  }
  for (const v of input.vaults) {
    const s = stat_for(v)
    if (!s) continue
    if (is_live(v)) s.live += 1
    if (is_idle(v)) s.idle += 1
    if (in_range(v.created_at)) s.new_files += 1
    if (sent_to_uw_in_range.has(v.id)) s.sent_to_uw += 1
    if (declined_in_range.has(v.id)) s.declined += 1
  }
  for (const f of funded.values()) {
    const v = vault_by_id.get(f.vault_id)!
    const s = stat_for(v)
    if (!s) continue
    s.funded += 1
    s.funded_amount += f.amount
    const d = days_between(new Date(v.created_at).getTime(), f.at)
    if (d >= 0) s.days_to_fund.push(d)
  }
  const advisors = [...by_advisor.values()]
    .filter((s) => s.live + s.new_files + s.funded + s.declined > 0)
    .map(({ days_to_fund, ...s }) => ({
      ...s,
      // Of the files that reached an end state in range, the share that funded.
      win_rate: s.funded + s.declined > 0 ? s.funded / (s.funded + s.declined) : null,
      median_days_to_fund: median(days_to_fund),
    }))
    .sort((a, b) => b.funded_amount - a.funded_amount || b.new_files - a.new_files || a.name.localeCompare(b.name))

  // ─── 2. Stuck deals (point in time) ────────────────────────────────────
  const stuck_in_stage = input.vaults
    .filter(is_live)
    .map((v) => {
      const since = latest.get(v.id)?.at ?? new Date(v.created_at).getTime()
      return {
        vault_id: v.id, file: file_name(v), owner: advisor_name(v), stage: stage_of(v),
        days: Math.floor(days_between(since, now_ms)),
        idle_days: Math.floor(days_between(activity.get(v.id) ?? since, now_ms)),
      }
    })
    .filter((r) => r.days >= STUCK_STAGE_DAYS)
    .sort((a, b) => b.days - a.days)

  const lenders_waiting = input.assignments
    .filter((a) => a.status === 'submitted' && a.admin_review !== 'rejected' && a.submitted_at && vault_by_id.has(a.client_id))
    .map((a) => {
      const v = vault_by_id.get(a.client_id)!
      return { vault_id: v.id, file: file_name(v), owner: advisor_name(v), lender: a.lender_name.trim(), days: Math.floor(days_between(new Date(a.submitted_at!).getTime(), now_ms)) }
    })
    .filter((r) => r.days >= LENDER_WAIT_DAYS)
    .sort((a, b) => b.days - a.days)

  // A request is answered by a non-rejected upload of the same code: on the
  // same business, or anywhere for client-scoped docs and for legacy requests
  // carrying no business. Mirrors lib/outstanding-documents.ts in bulk.
  const uploaded = new Set<string>()
  for (const u of input.uploads) {
    const code = u.doc_code || u.category
    if (!code || u.status === 'rejected') continue
    uploaded.add(`${u.user_id}|*|${code}`)
    if (u.business_profile_id) uploaded.add(`${u.user_id}|${u.business_profile_id}|${code}`)
  }
  const owed = new Map<string, { count: number; oldest: number }>()
  for (const r of input.requests) {
    const v = vault_by_user.get(r.user_id)
    if (!v || !is_live(v) || !r.code || !r.requested_at) continue
    if (r.code === LENDER_DOCUMENTATION_DOC_CODE || r.requested_via === 'staff_silent_slot') continue
    const scope = r.business_profile_id && !isClientScopedDoc(r.code) ? r.business_profile_id : '*'
    if (uploaded.has(`${r.user_id}|${scope}|${r.code}`)) continue
    const age = days_between(new Date(r.requested_at).getTime(), now_ms)
    if (age < DOCS_OWED_DAYS) continue
    const cur = owed.get(v.id) ?? { count: 0, oldest: 0 }
    owed.set(v.id, { count: cur.count + 1, oldest: Math.max(cur.oldest, Math.floor(age)) })
  }
  const docs_owed = [...owed.entries()]
    .map(([id, o]) => {
      const v = vault_by_id.get(id)!
      return { vault_id: id, file: file_name(v), owner: advisor_name(v), docs: o.count, days: o.oldest }
    })
    .sort((a, b) => b.days - a.days)

  // ─── 3. Lender results: submissions sent in range, per round ───────────
  type LenderStat = { lender: string; submitted: number; approved: number; declined: number; funded: number; waiting: number; answer_days: number[] }
  const by_lender = new Map<string, LenderStat>()
  for (const a of input.assignments) {
    if (a.admin_review === 'rejected' || !in_range(a.submitted_at) || !vault_by_id.has(a.client_id)) continue
    const key = a.lender_name.trim().toLowerCase()
    let s = by_lender.get(key)
    if (!s) by_lender.set(key, (s = { lender: a.lender_name.trim(), submitted: 0, approved: 0, declined: 0, funded: 0, waiting: 0, answer_days: [] }))
    s.submitted += 1
    if (a.status === 'approved_by_lender') s.approved += 1
    else if (a.status === 'declined_by_lender') s.declined += 1
    else if (a.status === 'funded') s.funded += 1
    else s.waiting += 1
    if (a.responded_at) {
      const d = days_between(new Date(a.submitted_at!).getTime(), new Date(a.responded_at).getTime())
      if (d >= 0) s.answer_days.push(d)
    }
  }
  const lenders = [...by_lender.values()]
    .map(({ answer_days, ...s }) => {
      const answered = s.approved + s.declined + s.funded
      return { ...s, approval_rate: answered > 0 ? (s.approved + s.funded) / answered : null, median_days_to_answer: median(answer_days) }
    })
    .sort((a, b) => b.submitted - a.submitted || a.lender.localeCompare(b.lender))

  // ─── 4. Lead sources ───────────────────────────────────────────────────
  const sources = new Map<string, { source: string; new_files: number; funded: number; funded_amount: number }>()
  const source_row = (v: VaultRow) => {
    const src = lead_source(v, v.advisor_id ? advisor_by_id.get(v.advisor_id) : undefined)
    let s = sources.get(src)
    if (!s) sources.set(src, (s = { source: src, new_files: 0, funded: 0, funded_amount: 0 }))
    return s
  }
  for (const v of input.vaults) if (in_range(v.created_at)) source_row(v).new_files += 1
  for (const f of funded.values()) {
    const s = source_row(vault_by_id.get(f.vault_id)!)
    s.funded += 1
    s.funded_amount += f.amount
  }
  // Only sources with activity in range, busiest first; "no source" always last.
  const lead_sources = [...sources.values()].sort((a, b) =>
    Number(a.source === NO_LEAD_SOURCE) - Number(b.source === NO_LEAD_SOURCE) ||
    b.new_files - a.new_files || b.funded_amount - a.funded_amount || a.source.localeCompare(b.source))

  return { advisors, stuck_in_stage, lenders_waiting, docs_owed, lenders, lead_sources }
}

export type Reports = ReturnType<typeof compute_reports>
