// src/components/layout/sidebar-parts.tsx
//
// The pieces every staff sidebar (advisor/partner/desk, admin, underwriting)
// shares, so the three stay one look: navy surface, quiet rows, the active row
// as a white/10 step with a mint icon.
'use client'

import Link from 'next/link'
import clsx from 'clsx'
import { ChevronDown, ChevronsLeft, ChevronsRight } from 'lucide-react'
import type { ReactNode } from 'react'

export const SIDEBAR_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint focus-visible:ring-offset-2 focus-visible:ring-offset-cb-navy'

/** `width` is the expanded width class pair, e.g. "w-64 md:w-64". */
export function sidebarAsideClass(mobileOpen: boolean, collapsed: boolean, width: 'w-64' | 'w-72') {
  return clsx(
    // inset-y-0, not h-dvh: Tailwind 3.3.7 has no dvh utilities.
    // transition-transform only: the drawer slides, the desktop collapse snaps.
    'fixed inset-y-0 left-0 z-50 flex flex-col overflow-y-auto overflow-x-hidden bg-cb-navy text-white transition-transform duration-200 ease-out md:translate-x-0',
    width,
    mobileOpen ? 'translate-x-0' : '-translate-x-full',
    collapsed ? 'md:w-20' : width === 'w-64' ? 'md:w-64' : 'md:w-72'
  )
}

export function SidebarOverlay({ open, onClose }: { open: boolean; onClose?: () => void }) {
  return (
    <div
      className={clsx(
        'fixed inset-0 z-40 bg-cb-navy/40 transition-opacity md:hidden',
        open ? 'opacity-100' : 'pointer-events-none opacity-0'
      )}
      onClick={onClose}
    />
  )
}

export function SidebarLink({
  href,
  label,
  icon,
  active,
  collapsed,
  onClick,
}: {
  href: string
  label: string
  icon: ReactNode
  active: boolean
  collapsed: boolean
  onClick?: () => void
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      title={collapsed ? label : undefined}
      aria-current={active ? 'page' : undefined}
      className={clsx(
        'flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors',
        collapsed && 'md:justify-center md:px-0',
        active ? 'bg-white/10 font-medium text-white' : 'text-white/60 hover:bg-white/5 hover:text-white',
        SIDEBAR_FOCUS
      )}
    >
      <span aria-hidden className={clsx('flex shrink-0 items-center', active && 'text-cb-mint')}>
        {icon}
      </span>
      <span className={clsx('truncate', collapsed && 'md:sr-only')}>{label}</span>
    </Link>
  )
}

/** A named group of links. Collapsible when expanded; a hairline when the rail is collapsed. */
export function SidebarSection({
  label,
  collapsed,
  open,
  onToggle,
  children,
}: {
  label: string
  collapsed: boolean
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <div className="mt-6">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={clsx(
          'mb-1 flex h-8 w-full items-center justify-between rounded-lg px-3 text-xs font-medium text-white/40 transition-colors hover:text-white/70',
          collapsed && 'md:hidden',
          SIDEBAR_FOCUS
        )}
      >
        {label}
        <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', !open && '-rotate-90')} />
      </button>
      {collapsed && <div className="mx-2 mb-2 hidden h-px bg-white/10 md:block" />}
      <ul className={clsx('space-y-1', !open && (collapsed ? 'hidden md:block' : 'hidden'))}>{children}</ul>
    </div>
  )
}

/** Desktop-only collapse button sitting on the sidebar's right edge. */
export function SidebarCollapseToggle({
  collapsed,
  expandedWidth,
  storageKey,
  onToggle,
}: {
  collapsed: boolean
  expandedWidth: 256 | 288
  storageKey: string
  onToggle?: () => void
}) {
  return (
    <button
      type="button"
      onClick={() => {
        onToggle?.()
        localStorage.setItem(storageKey, collapsed ? '0' : '1')
      }}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      title={collapsed ? 'Expand' : 'Collapse'}
      className="fixed z-50 hidden h-7 w-7 items-center justify-center rounded-full border border-black/10 bg-white text-slate-500 transition-colors hover:text-cb-navy focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cb-mint md:flex"
      style={{ top: 26, left: (collapsed ? 80 : expandedWidth) - 14 }}
    >
      {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
    </button>
  )
}

export function SidebarSignOut({ collapsed, onSignOut }: { collapsed: boolean; onSignOut: () => void }) {
  return (
    <div className="border-t border-white/10 px-3 py-4">
      <button
        type="button"
        onClick={onSignOut}
        title={collapsed ? 'Sign out' : undefined}
        className={clsx(
          'flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm text-white/60 transition-colors hover:bg-white/5 hover:text-white',
          collapsed && 'md:justify-center md:px-0',
          SIDEBAR_FOCUS
        )}
      >
        <span aria-hidden className="material-symbols-outlined shrink-0 !text-[20px]">logout</span>
        <span className={clsx(collapsed && 'md:sr-only')}>Sign out</span>
      </button>
    </div>
  )
}

/** `byline` sits under the wordmark (admin: the Shield lockup, whose PNG is dark-only). */
export function SidebarBrand({ collapsed, onClose, byline }: { collapsed: boolean; onClose?: () => void; byline?: string }) {
  return (
    <div className={clsx('relative flex h-20 shrink-0 items-center', collapsed ? 'px-6 md:justify-center md:px-0' : 'px-6')}>
      <div className={clsx(collapsed && 'md:hidden')}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/CBLOGOWHITE.png" alt="Credit Banc" className="h-7 w-auto" />
        {byline && <p className="mt-1 text-xs text-white/50">{byline}</p>}
      </div>
      {collapsed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src="/cb-logo.png" alt="" className="hidden h-9 w-9 max-w-none shrink-0 md:block" />
      )}
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sidebar"
          className={clsx('absolute right-4 inline-flex h-9 w-9 items-center justify-center rounded-lg text-white/60 hover:bg-white/5 hover:text-white md:hidden', SIDEBAR_FOCUS)}
        >
          <span aria-hidden className="material-symbols-outlined !text-[20px]">close</span>
        </button>
      )}
    </div>
  )
}
