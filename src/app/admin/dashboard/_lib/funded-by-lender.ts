// src/app/admin/dashboard/_lib/funded-by-lender.ts
//
// Rolls the funded events of a period up per lender: how many deals each one
// funded and for how much. The lender name is free text (UW can type "Other"),
// so grouping ignores case and stray whitespace and keeps the first spelling.

export const LENDER_NOT_RECORDED = 'Lender not recorded'

export interface LenderFundedStat {
  lender: string
  deals: number
  amount: number
  /** Share of the period's funded dollars, 0–1. */
  share: number
}

export function group_funded_by_lender(
  events: Array<{ amount: number; lender: string | null | undefined }>
): LenderFundedStat[] {
  const by_lender = new Map<string, { lender: string; deals: number; amount: number }>()
  let total = 0
  for (const e of events) {
    const name = e.lender?.trim() || LENDER_NOT_RECORDED
    const key = name.toLowerCase()
    const cur = by_lender.get(key) ?? { lender: name, deals: 0, amount: 0 }
    cur.deals += 1
    cur.amount += e.amount
    total += e.amount
    by_lender.set(key, cur)
  }
  return Array.from(by_lender.values())
    .map((s) => ({ ...s, share: total > 0 ? s.amount / total : 0 }))
    .sort((a, b) => b.amount - a.amount || b.deals - a.deals || a.lender.localeCompare(b.lender))
}
