// src/app/admin/reports/page.tsx
//
// Admin Reports: advisor performance, stuck deals, lender results and lead
// sources. Overview stays the one-glance page; this is where the depth lives.
// Same range + advisor filter as Overview; the numbers come from _lib/reports.

import Link from 'next/link'
import { createClient } from '@supabase/supabase-js'
import { resolve_range } from '../dashboard/_lib/range'
import { DateRangePicker } from '../dashboard/_components/date-range-picker'
import { AdvisorFilter } from '../dashboard/_components/advisor-filter'
import { fetchAllRows } from '@/lib/supabase/fetch-all'
import {
  compute_reports,
  IDLE_DAYS,
  STUCK_STAGE_DAYS,
  LENDER_WAIT_DAYS,
  DOCS_OWED_DAYS,
  NO_LEAD_SOURCE,
  type ReportInput,
  type Reports,
} from './_lib/reports'

export const dynamic = 'force-dynamic'

const supabase_admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
)

// Every read spans all clients, so every read is paged (PostgREST caps at 1000).
async function load_input(advisor_id: string | null): Promise<ReportInput> {
  const all = <T,>(table: string, columns: string, scope?: (q: any) => any) =>
    fetchAllRows<T>(() => {
      const q = supabase_admin.from(table).select(columns)
      return (scope ? scope(q) : q).order('id', { ascending: true })
    })

  const results = await Promise.all([
    all<ReportInput['vaults'][number]>(
      'client_data_vault',
      'id, user_id, client_name, company_name, advisor_id, advisor_name, created_at, capital_requested, referral_partner_id, affiliate_lead_id, iso_partner_id, lead_source, lead_source_detail',
      advisor_id ? (q) => q.eq('advisor_id', advisor_id) : undefined,
    ),
    all<ReportInput['advisors'][number]>('advisors', 'id, first_name, last_name, is_external, external_advisor_id, referral_partner_id'),
    fetchAllRows<ReportInput['history'][number]>(() =>
      supabase_admin
        .from('loan_status_history')
        .select('client_vault_id, status, created_at, funding_deal_id')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
    ),
    all<any>('funding_deals', 'id, funded_amount, business_profiles!inner(client_vault_id)'),
    all<ReportInput['assignments'][number]>(
      'client_lender_assignments',
      'id, client_id, lender_name, status, admin_review, submitted_at, responded_at',
    ),
    all<any>(
      'client_dynamic_documents',
      'id, user_id, business_profile_id, requested_at, requested_via, required_documents(code)',
      (q) => q.eq('is_active', true),
    ),
    all<ReportInput['uploads'][number]>('user_documents', 'id, user_id, doc_code, category, status, business_profile_id, upload_date'),
  ])

  // A partial read would quietly understate every number on the page.
  const failed = results.find((r) => r.error)
  if (failed) throw new Error(`Reports could not load: ${failed.error!.message}`)
  const [vaults, advisors, history, deals, assignments, requests, uploads] = results.map((r) => r.data)

  return {
    vaults: vaults as ReportInput['vaults'],
    advisors: advisors as ReportInput['advisors'],
    history: history as ReportInput['history'],
    deals: deals.map((d: any) => ({ id: d.id, funded_amount: d.funded_amount, client_vault_id: d.business_profiles?.client_vault_id ?? null })),
    assignments: assignments as ReportInput['assignments'],
    requests: requests.map((r: any) => ({
      user_id: r.user_id,
      business_profile_id: r.business_profile_id,
      requested_at: r.requested_at,
      requested_via: r.requested_via,
      code: (Array.isArray(r.required_documents) ? r.required_documents[0] : r.required_documents)?.code ?? null,
    })),
    uploads: uploads as ReportInput['uploads'],
  }
}

const STAGE_LABEL: Record<string, string> = {
  created: 'Created',
  onboarding: 'Onboarding',
  documents_requested: 'Docs requested',
  documents_received: 'Docs received',
  under_review: 'In review',
  lender_matched: 'Matched',
  consulting_program: 'Consulting',
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2'
const CARD = 'rounded-2xl border border-black/5 bg-white p-5 sm:p-6'
const FILE_LINK = `rounded font-medium text-cb-navy underline decoration-transparent underline-offset-4 transition-colors hover:decoration-cb-navy ${FOCUS}`
const TH = 'pb-2 text-left text-xs font-medium text-slate-500'
const TH_NUM = 'whitespace-nowrap pb-2 pl-3 text-right text-xs font-medium text-slate-500'
const TD = 'py-2.5'
const TD_NUM = 'py-2.5 text-right tabular-nums'

const fmt_money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`
const fmt_pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`)
const fmt_days = (v: number | null) => (v === null ? '–' : `${Math.round(v)}d`)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface PageProps {
  searchParams: Promise<{ range?: string; from?: string; to?: string; advisor?: string }>
}

export default async function AdminReportsPage({ searchParams }: PageProps) {
  const params = await searchParams
  const range = resolve_range(params)
  const advisor_id = params.advisor && params.advisor.length > 0 ? params.advisor : null

  const [input, advisors_list] = await Promise.all([
    load_input(advisor_id),
    supabase_admin
      .from('advisors')
      .select('id, first_name, last_name')
      .eq('is_active', true)
      .is('is_external', false)
      .order('first_name', { ascending: true }),
  ])
  const r = compute_reports(input, range, new Date())

  const advisor_options = (advisors_list.data ?? []).map((a) => ({
    id: a.id as string,
    name: `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim() || 'Unknown',
  }))
  const selected_advisor = advisor_id ? advisor_options.find((a) => a.id === advisor_id) : null

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-cb-navy">Reports</h1>
          <p className="mt-1 text-sm text-slate-600">
            {range.label} for {selected_advisor ? selected_advisor.name : 'all advisors'}. Stuck deals are as of today
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AdvisorFilter advisors={advisor_options} />
          <DateRangePicker />
        </div>
      </header>

      <AdvisorPerformance rows={r.advisors} />
      <StuckDeals r={r} />
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-5">
        <LenderResults rows={r.lenders} />
        <LeadSources rows={r.lead_sources} />
      </div>
    </div>
  )
}

function SectionHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-base font-semibold text-cb-navy">{title}</h2>
      {sub && <p className="mt-0.5 text-sm text-slate-500">{sub}</p>}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-slate-500">{children}</p>
}

// The page's one signature: amber means someone needs to act on this.
function Dot({ on }: { on: boolean }) {
  return <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${on ? 'bg-amber-500' : 'bg-slate-200'}`} />
}

function AdvisorPerformance({ rows }: { rows: Reports['advisors'] }) {
  return (
    <section className={CARD}>
      <SectionHead
        title="Advisor performance"
        sub={`Activity in the selected range. Live and idle files are as of today; idle means no activity in ${IDLE_DAYS} days`}
      />
      {rows.length === 0 ? (
        <Empty>No advisor activity in this range</Empty>
      ) : (
        <div className="-mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6">
          <table className="w-full min-w-[56rem] text-sm">
            <thead>
              <tr>
                <th scope="col" className={TH}>Advisor</th>
                <th scope="col" className={TH_NUM}>Live files</th>
                <th scope="col" className={TH_NUM}>Idle</th>
                <th scope="col" className={TH_NUM}>New files</th>
                <th scope="col" className={TH_NUM}>Sent to UW</th>
                <th scope="col" className={TH_NUM}>Funded</th>
                <th scope="col" className={TH_NUM}>Funded $</th>
                <th scope="col" className={TH_NUM} title="Funded ÷ (funded + declined) in range">Win rate</th>
                <th scope="col" className={TH_NUM} title="Median days from file created to funded">Days to fund</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {rows.map((a) => (
                <tr key={a.advisor_id}>
                  <td className={`${TD} text-cb-navy`}>{a.name}</td>
                  <td className={`${TD_NUM} text-cb-navy`}>{a.live}</td>
                  <td className={`${TD_NUM} ${a.idle > 0 ? 'font-medium text-amber-700' : 'text-slate-400'}`}>{a.idle}</td>
                  <td className={`${TD_NUM} text-cb-navy`}>{a.new_files}</td>
                  <td className={`${TD_NUM} text-cb-navy`}>{a.sent_to_uw}</td>
                  <td className={`${TD_NUM} ${a.funded > 0 ? 'text-cb-navy' : 'text-slate-400'}`}>{a.funded}</td>
                  <td className={`${TD_NUM} ${a.funded_amount > 0 ? 'font-medium text-cb-emerald700' : 'text-slate-400'}`}>
                    {fmt_money(a.funded_amount)}
                  </td>
                  <td className={`${TD_NUM} text-slate-600`}>{fmt_pct(a.win_rate)}</td>
                  <td className={`${TD_NUM} text-slate-600`}>{fmt_days(a.median_days_to_fund)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function StuckList({
  title,
  sub,
  empty,
  rows,
}: {
  title: string
  sub: string
  empty: string
  rows: Array<{ key: string; vault_id: string; file: string; detail: string; owner: string; days: number }>
}) {
  return (
    <section className={CARD}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-cb-navy">{title}</h3>
          <p className="mt-0.5 text-sm text-slate-500">{sub}</p>
        </div>
        <span className={`shrink-0 font-headline text-2xl font-semibold tabular-nums ${rows.length > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
          {rows.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <ul className="-mx-2 max-h-96 divide-y divide-black/5 overflow-y-auto px-2">
          {rows.map((row) => (
            <li key={row.key} className="flex items-center gap-3 py-2.5 text-sm">
              <Dot on />
              <span className="min-w-0 flex-1">
                <Link href={`/admin/clients/${row.vault_id}`} className={`block truncate ${FILE_LINK}`}>{row.file}</Link>
                <span className="block truncate text-xs text-slate-500">{row.detail}, {row.owner}</span>
              </span>
              <span className="shrink-0 tabular-nums text-slate-600">{row.days}d</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function StuckDeals({ r }: { r: Reports }) {
  return (
    <div>
      <h2 className="mb-3 text-base font-semibold text-cb-navy">Stuck deals</h2>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <StuckList
          title="Too long in a stage"
          sub={`Live files unchanged for ${STUCK_STAGE_DAYS}+ days`}
          empty="Every live file moved recently"
          rows={r.stuck_in_stage.map((s) => ({
            key: s.vault_id,
            vault_id: s.vault_id,
            file: s.file,
            detail: `${STAGE_LABEL[s.stage] ?? s.stage}${s.idle_days >= IDLE_DAYS ? `, idle ${s.idle_days}d` : ''}`,
            owner: s.owner,
            days: s.days,
          }))}
        />
        <StuckList
          title="Lenders not answering"
          sub={`Submitted ${LENDER_WAIT_DAYS}+ days ago, no answer recorded`}
          empty="No lender is overdue"
          rows={r.lenders_waiting.map((l, i) => ({
            key: `${l.vault_id}:${l.lender}:${i}`,
            vault_id: l.vault_id,
            file: l.file,
            detail: l.lender,
            owner: l.owner,
            days: l.days,
          }))}
        />
        <StuckList
          title="Documents owed"
          sub={`Requested ${DOCS_OWED_DAYS}+ days ago, nothing uploaded`}
          empty="No client owes an old document"
          rows={r.docs_owed.map((d) => ({
            key: d.vault_id,
            vault_id: d.vault_id,
            file: d.file,
            detail: plural(d.docs, 'document'),
            owner: d.owner,
            days: d.days,
          }))}
        />
      </div>
    </div>
  )
}

const OUTCOMES = [
  { key: 'funded', label: 'Funded', bar: 'bg-cb-mint' },
  { key: 'approved', label: 'Approved', bar: 'bg-cb-navy' },
  { key: 'declined', label: 'Declined', bar: 'bg-slate-300' },
  { key: 'waiting', label: 'Waiting', bar: 'bg-amber-400' },
] as const

function LenderResults({ rows }: { rows: Reports['lenders'] }) {
  return (
    <section className={`${CARD} xl:col-span-3`}>
      <SectionHead title="Lender results" sub="Submissions sent in this range, each funding round counted on its own" />
      {rows.length === 0 ? (
        <Empty>No submissions sent in this range</Empty>
      ) : (
        <>
          <ul aria-label="Legend" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
            {OUTCOMES.map((o) => (
              <li key={o.key} className="flex items-center gap-1.5">
                <span aria-hidden className={`h-2 w-2 rounded-full ${o.bar}`} />
                {o.label}
              </li>
            ))}
          </ul>
          {/* Every lender ever sent to can be 50+ rows: scroll inside the card, header pinned. */}
          <div className="relative -mx-5 max-h-96 overflow-auto px-5 sm:-mx-6 sm:px-6">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="sticky top-0 z-10 bg-white">
                <tr>
                  <th scope="col" className={TH}>Lender</th>
                  <th scope="col" className={`${TH} w-2/5`}>Outcomes</th>
                  <th scope="col" className={TH_NUM}>Sent</th>
                  <th scope="col" className={TH_NUM} title="(Approved + funded) ÷ answered">Approval</th>
                  <th scope="col" className={TH_NUM} title="Median days from submitted to answered">Answers in</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5">
                {rows.map((l) => (
                  <tr key={l.lender}>
                    <td className={`${TD} pr-4 text-cb-navy`}>{l.lender}</td>
                    <td className={TD}>
                      <span
                        className="flex h-2 gap-px overflow-hidden rounded-full bg-slate-100"
                        title={OUTCOMES.map((o) => `${l[o.key]} ${o.label.toLowerCase()}`).join(', ')}
                      >
                        {OUTCOMES.map((o) =>
                          l[o.key] > 0 ? <span key={o.key} className={o.bar} style={{ width: `${(l[o.key] / l.submitted) * 100}%` }} /> : null
                        )}
                      </span>
                      <span className="sr-only">{OUTCOMES.map((o) => `${l[o.key]} ${o.label.toLowerCase()}`).join(', ')}</span>
                    </td>
                    <td className={`${TD_NUM} text-cb-navy`}>{l.submitted}</td>
                    <td className={`${TD_NUM} text-slate-600`}>{fmt_pct(l.approval_rate)}</td>
                    <td className={`${TD_NUM} text-slate-600`}>{fmt_days(l.median_days_to_answer)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

function LeadSources({ rows }: { rows: Reports['lead_sources'] }) {
  const unknown = rows.find((s) => s.source === NO_LEAD_SOURCE)
  const total_new = rows.reduce((sum, s) => sum + s.new_files, 0)
  return (
    <section className={`${CARD} xl:col-span-2`}>
      <SectionHead title="Lead sources" sub="New files and funded deals in this range, by where the file came from" />
      {rows.length === 0 && <Empty>No new files or funded deals in this range</Empty>}
      <table className={rows.length === 0 ? 'hidden' : 'w-full text-sm'}>
        <thead>
          <tr>
            <th scope="col" className={TH}>Source</th>
            <th scope="col" className={TH_NUM}>New</th>
            <th scope="col" className={TH_NUM}>Funded</th>
            <th scope="col" className={TH_NUM}>Funded $</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/5">
          {rows.map((s) => (
            <tr key={s.source}>
              <td className={`${TD} ${s.source === NO_LEAD_SOURCE ? 'text-slate-500' : 'text-cb-navy'}`}>{s.source}</td>
              <td className={`${TD_NUM} text-cb-navy`}>{s.new_files}</td>
              <td className={`${TD_NUM} ${s.funded > 0 ? 'text-cb-navy' : 'text-slate-400'}`}>{s.funded}</td>
              <td className={`${TD_NUM} ${s.funded_amount > 0 ? 'font-medium text-cb-emerald700' : 'text-slate-400'}`}>
                {fmt_money(s.funded_amount)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {unknown && unknown.new_files > 0 && (
        <p className="mt-4 border-t border-black/5 pt-4 text-xs text-slate-500">
          {unknown.new_files} of {plural(total_new, 'new file')} have no lead source recorded. Set it on the client file,
          in the Team card
        </p>
      )}
    </section>
  )
}
