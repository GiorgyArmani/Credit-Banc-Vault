// src/app/admin/dashboard/_components/date-range-picker.tsx
'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Calendar, ChevronDown, Loader2 } from 'lucide-react'
import clsx from 'clsx'

const PRESETS: Array<{ key: string; label: string }> = [
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: '90d', label: '90d' },
  { key: 'mtd', label: 'MTD' },
  { key: 'qtd', label: 'QTD' },
  { key: 'ytd', label: 'YTD' },
]

export function DateRangePicker() {
  const router = useRouter()
  const params = useSearchParams()
  const [is_pending, start_transition] = useTransition()
  const current = params.get('range') ?? '30d'
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const is_custom = !!(from && to)

  const [custom_open, set_custom_open] = useState(false)
  const [draft_from, set_draft_from] = useState(from)
  const [draft_to, set_draft_to] = useState(to)

  const apply_preset = (key: string) => {
    const next = new URLSearchParams(params.toString())
    next.set('range', key)
    next.delete('from')
    next.delete('to')
    start_transition(() => router.push(`?${next.toString()}`, { scroll: false }))
  }

  const apply_custom = () => {
    if (!draft_from || !draft_to) return
    const next = new URLSearchParams(params.toString())
    next.delete('range')
    next.set('from', draft_from)
    next.set('to', draft_to)
    set_custom_open(false)
    start_transition(() => router.push(`?${next.toString()}`, { scroll: false }))
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div role="group" aria-label="Date range" className="flex rounded-lg border border-black/10 bg-white p-0.5">
        {PRESETS.map((p) => {
          const active = !is_custom && current === p.key
          return (
            <button
              key={p.key}
              onClick={() => apply_preset(p.key)}
              aria-pressed={active}
              disabled={is_pending}
              className={clsx(
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2',
                active
                  ? 'bg-cb-navy text-white'
                  : 'text-slate-600 hover:text-cb-navy',
                is_pending && 'opacity-50 cursor-not-allowed'
              )}
            >
              {p.label}
            </button>
          )
        })}

        <div className="relative">
          <button
            onClick={() => set_custom_open((v) => !v)}
            aria-expanded={custom_open}
            disabled={is_pending}
            className={clsx(
              'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2',
              is_custom
                ? 'bg-cb-navy text-white'
                : 'text-slate-600 hover:text-cb-navy'
            )}
          >
            <Calendar aria-hidden className="h-3.5 w-3.5" />
            {is_custom ? `${from} to ${to}` : 'Custom'}
            <ChevronDown aria-hidden className="h-3.5 w-3.5" />
          </button>

          {custom_open && (
            <div className="absolute right-0 top-full z-50 mt-2 w-64 space-y-3 rounded-xl border border-black/10 bg-white p-4 shadow-lg">
              <div>
                <label htmlFor="range-from" className="mb-1.5 block text-sm font-medium text-slate-700">From</label>
                <input
                  id="range-from"
                  type="date"
                  value={draft_from}
                  onChange={(e) => set_draft_from(e.target.value)}
                  className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm text-cb-navy focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30"
                />
              </div>
              <div>
                <label htmlFor="range-to" className="mb-1.5 block text-sm font-medium text-slate-700">To</label>
                <input
                  id="range-to"
                  type="date"
                  value={draft_to}
                  onChange={(e) => set_draft_to(e.target.value)}
                  className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm text-cb-navy focus:border-cb-emerald600 focus:outline-none focus:ring-2 focus:ring-cb-mint/30"
                />
              </div>
              <button
                onClick={apply_custom}
                disabled={!draft_from || !draft_to || is_pending}
                className="w-full rounded-lg bg-cb-navy py-2 text-sm font-medium text-white transition-colors hover:bg-cb-navy/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2"
              >
                Apply range
              </button>
            </div>
          )}
        </div>
      </div>

      {is_pending && <Loader2 className="h-4 w-4 text-slate-400 animate-spin" />}
    </div>
  )
}
