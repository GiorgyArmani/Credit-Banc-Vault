//src/components/layout/advisor/sidebar.tsx
'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import clsx from 'clsx'
import {
  SIDEBAR_FOCUS,
  SidebarBrand,
  SidebarCollapseToggle,
  SidebarLink,
  SidebarOverlay,
  SidebarSignOut,
  sidebarAsideClass,
} from '@/components/layout/sidebar-parts'

type SidebarProps = {
  mobileOpen?: boolean
  onMobileClose?: () => void
  collapsed?: boolean
  onToggleCollapsed?: () => void
  /** Which portal this sidebar is mounted in. Every nav href hangs off it, so
   *  the same sidebar serves the advisor portal and the partner deal desk. */
  basePath?: string
  /** Where "Dashboard" points. Defaults to basePath, which is right for the
   *  advisor portal (/advisor/dashboard is a real page) but NOT for the partner
   *  deal desk: /partner is only a route prefix — its landing page is
   *  /partner/deals, because /partner/dashboard is the referral book. */
  dashboardHref?: string
  /** Appended after the standard items. The partner deal desk uses this for
   *  "My Referrals", which has no advisor-portal equivalent. */
  extraNavItems?: { label: string; href: string; icon?: string }[]
}

export function Sidebar({
  mobileOpen = false,
  onMobileClose,
  collapsed = false,
  onToggleCollapsed,
  basePath = '/advisor/dashboard',
  dashboardHref,
  extraNavItems = [],
}: SidebarProps) {
  const pathname = usePathname()
  const supabase = createClient()

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    localStorage.clear()
    sessionStorage.clear()
    window.location.href = '/'
  }

  const navItems = [
    { label: 'Dashboard', href: dashboardHref ?? basePath, icon: 'dashboard' },
    { label: 'Pipeline', href: `${basePath}/pipeline`, icon: 'account_tree' },
    { label: 'Prospects', href: `${basePath}/prospects`, icon: 'person_search' },
    { label: 'Clients', href: `${basePath}/clients`, icon: 'verified_user' },
    ...extraNavItems.map(i => ({ ...i, icon: i.icon ?? 'group' })),
  ]

  // Exact match for Dashboard (every other href starts with it); prefix match
  // for the rest so a client file still lights up "Clients".
  const homeHref = dashboardHref ?? basePath
  const isActive = (href: string) =>
    href === homeHref ? pathname === href : pathname === href || !!pathname?.startsWith(`${href}/`)

  return (
    <>
      <SidebarOverlay open={mobileOpen} onClose={onMobileClose} />

      <aside aria-label="Sidebar navigation" className={sidebarAsideClass(mobileOpen, collapsed, 'w-64')}>
        <SidebarBrand collapsed={collapsed} onClose={onMobileClose} />

        <nav className="flex-1 px-3">
          <ul className="space-y-1">
            {navItems.map(({ href, label, icon }) => (
              <li key={href}>
                <SidebarLink
                  href={href}
                  label={label}
                  icon={<span className="material-symbols-outlined !text-[20px]">{icon}</span>}
                  active={isActive(href)}
                  collapsed={collapsed}
                  onClick={onMobileClose}
                />
              </li>
            ))}
          </ul>

          <div className="mt-6 space-y-2 border-t border-white/10 pt-6">
            <Link
              href={`${basePath}/clients/new`}
              onClick={onMobileClose}
              title={collapsed ? 'New funding' : undefined}
              className={clsx(
                'flex h-10 items-center justify-center gap-2 rounded-lg bg-cb-mint px-3 text-sm font-semibold text-cb-navy transition-colors hover:bg-cb-mint/90',
                SIDEBAR_FOCUS
              )}
            >
              <span aria-hidden className="material-symbols-outlined !text-[20px]">add</span>
              <span className={clsx(collapsed && 'md:sr-only')}>New funding</span>
            </Link>
            <Link
              href={`${basePath}/clients/new/speed`}
              onClick={onMobileClose}
              title={collapsed ? 'Fast funding' : undefined}
              className={clsx(
                'flex h-10 items-center justify-center gap-2 rounded-lg border border-white/15 px-3 text-sm font-medium text-white transition-colors hover:bg-white/5',
                SIDEBAR_FOCUS
              )}
            >
              <span aria-hidden className="material-symbols-outlined !text-[20px]">bolt</span>
              <span className={clsx(collapsed && 'md:sr-only')}>Fast funding</span>
            </Link>
          </div>
        </nav>

        <SidebarSignOut collapsed={collapsed} onSignOut={handleSignOut} />
      </aside>

      <SidebarCollapseToggle
        collapsed={collapsed}
        expandedWidth={256}
        storageKey="sidebar_collapsed"
        onToggle={onToggleCollapsed}
      />
    </>
  )
}
