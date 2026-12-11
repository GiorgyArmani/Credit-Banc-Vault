// src/app/admin/dashboard/_components/funded-sparkline.tsx
'use client'

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

interface SeriesPoint {
  date: string
  amount: number
  count: number
}

type Point = SeriesPoint & { total: number }

const NAVY = '#202536'
const MINT = '#55cf9e'

const fmt_money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`
const fmt_axis = (v: number) =>
  v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `$${Math.round(v / 1_000)}K` : `$${v}`
const fmt_day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function CustomTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: Point }> }) {
  if (!active || !payload?.[0]) return null
  const p = payload[0].payload
  return (
    <div className="rounded-lg border border-black/10 bg-white px-3 py-2 text-xs shadow-sm">
      <p className="font-medium text-cb-navy">{fmt_day(p.date)}</p>
      <p className="mt-0.5 tabular-nums text-slate-600">
        {p.count > 0 ? `${fmt_money(p.amount)} funded · ${p.count} ${p.count === 1 ? 'deal' : 'deals'}` : 'No deals funded'}
      </p>
      <p className="tabular-nums text-slate-500">{fmt_money(p.total)} so far</p>
    </div>
  )
}

/**
 * Running total of funded dollars across the range. Daily amounts are spiky
 * (one or two deals a month reads as a flat line with a needle), so the chart
 * shows how the period builds up; the tooltip still gives each day's figure.
 */
export function FundedSparkline({ data }: { data: SeriesPoint[] }) {
  const points = data.reduce<Point[]>(
    (acc, d) => [...acc, { ...d, total: (acc.at(-1)?.total ?? 0) + d.amount }],
    []
  )
  const running = points.at(-1)?.total ?? 0

  if (running === 0) {
    return (
      <div className="flex h-56 items-center justify-center rounded-xl border border-dashed border-black/10 text-sm text-slate-500">
        No deals funded in this range
      </div>
    )
  }

  return (
    <div className="h-56 w-full" role="img" aria-label={`Funded running total, reaching ${fmt_money(running)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="funded-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={MINT} stopOpacity={0.28} />
              <stop offset="100%" stopColor={MINT} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="rgba(0,0,0,0.06)" />
          <XAxis
            dataKey="date"
            tickFormatter={fmt_day}
            tick={{ fontSize: 11, fill: '#64748b' }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            minTickGap={48}
          />
          <YAxis
            tickFormatter={fmt_axis}
            tick={{ fontSize: 11, fill: '#64748b' }}
            tickLine={false}
            axisLine={false}
            width={52}
            domain={[0, (max: number) => max * 1.1]}
          />
          <Tooltip content={<CustomTooltip />} cursor={{ stroke: NAVY, strokeOpacity: 0.15 }} />
          <Area
            type="stepAfter"
            dataKey="total"
            stroke={MINT}
            strokeWidth={2}
            fill="url(#funded-fill)"
            isAnimationActive={false}
            activeDot={{ r: 4, fill: NAVY, stroke: '#fff', strokeWidth: 2 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
