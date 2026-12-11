// src/app/admin/dashboard/_components/advisor-filter.tsx
'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { useTransition } from 'react'
import { Users } from 'lucide-react'
import clsx from 'clsx'

interface AdvisorOption {
  id: string
  name: string
}

export function AdvisorFilter({ advisors }: { advisors: AdvisorOption[] }) {
  const router = useRouter()
  const params = useSearchParams()
  const [is_pending, start_transition] = useTransition()
  const current = params.get('advisor') ?? ''

  const apply = (advisor_id: string) => {
    const next = new URLSearchParams(params.toString())
    if (advisor_id) next.set('advisor', advisor_id)
    else next.delete('advisor')
    start_transition(() => router.push(`?${next.toString()}`, { scroll: false }))
  }

  return (
    <div className="flex items-center gap-2 rounded-lg border border-black/10 bg-white px-3 py-1 focus-within:ring-2 focus-within:ring-cb-mint">
      <Users aria-hidden className="h-4 w-4 shrink-0 text-slate-500" />
      <select
        aria-label="Advisor"
        value={current}
        onChange={(e) => apply(e.target.value)}
        disabled={is_pending}
        className={clsx(
          'max-w-[200px] cursor-pointer bg-transparent py-1 pr-1 text-sm font-medium text-cb-navy focus:outline-none',
          is_pending && 'opacity-50 cursor-not-allowed',
        )}
      >
        <option value="">All advisors</option>
        {advisors.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </div>
  )
}
