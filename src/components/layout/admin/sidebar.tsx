// src/components/layout/admin/sidebar.tsx
'use client'

import { useState } from 'react'
import { usePathname } from 'next/navigation'
import {
  LayoutDashboard,
  ShieldCheck,
  BarChart3,
  Search,
  Database,
  Users,
  LayoutGrid,
  Gift,
  Handshake,
  UserPlus,
  CreditCard,
  MonitorPlay,
  FolderOpen,
  ListChecks,
  ChartColumn,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import {
  SidebarBrand,
  SidebarCollapseToggle,
  SidebarLink,
  SidebarOverlay,
  SidebarSection,
  SidebarSignOut,
  sidebarAsideClass,
} from '@/components/layout/sidebar-parts'

type SidebarProps = {
  mobileOpen?: boolean
  onMobileClose?: () => void
  collapsed?: boolean
  onToggleCollapsed?: () => void
}

const mainNavItems: { label: string; href: string; icon: typeof Gift; exact?: boolean }[] = [
  { label: 'Overview', href: '/admin/dashboard', icon: ShieldCheck, exact: true },
  { label: 'Reports', href: '/admin/reports', icon: ChartColumn },
  { label: 'Affiliates', href: '/admin/affiliates', icon: Gift },
  // Level-2 referral partners (CPAs, bankers). A separate program from
  // Affiliates (different table, payout and portal), so its own entry.
  { label: 'Referral partners', href: '/admin/referral-partners', icon: Handshake },
  // Partner webinar + resource libraries (Tier 1 + Tier 2 view them in /partner).
  { label: 'Webinars', href: '/admin/webinars', icon: MonitorPlay },
  { label: 'Resource library', href: '/admin/resources', icon: FolderOpen },
  // Partner+ is PAYING external advisors ($100/mo, Stripe), a third program.
  { label: 'Partner+', href: '/admin/partner-plus', icon: CreditCard },
  // Staff access is invitation-only; the only way to hand out an
  // advisor / underwriting / setter account.
  { label: 'Team access', href: '/admin/team', icon: UserPlus },
]

const uwNavItems = [
  { label: 'Review queue', href: '/admin/uw/dashboard', icon: LayoutDashboard },
  { label: 'Bank analysis', href: '/admin/uw/bank-analysis', icon: BarChart3 },
  { label: 'Lender match', href: '/admin/uw/lender-match', icon: Search },
  { label: 'Lender database', href: '/admin/uw/lender-guidelines', icon: Database },
  { label: 'Loan types', href: '/admin/uw/loan-types', icon: ListChecks },
]

const advisorNavItems = [
  { label: 'Pipeline', href: '/admin/pipeline', icon: LayoutGrid },
  { label: 'Prospects', href: '/admin/prospects', icon: Users },
  { label: 'Clients', href: '/admin/clients', icon: ShieldCheck },
]

export function Sidebar({
  mobileOpen = false,
  onMobileClose,
  collapsed = false,
  onToggleCollapsed,
}: SidebarProps) {
  const pathname = usePathname()
  const supabase = createClient()
  const [uwOpen, setUwOpen] = useState(true)
  const [advOpen, setAdvOpen] = useState(true)

  const handleSignOut = async () => {
    await supabase.auth.signOut()
    localStorage.clear()
    sessionStorage.clear()
    window.location.href = '/'
  }

  const isActive = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || !!pathname?.startsWith(`${href}/`)
  const icon = (Icon: typeof Gift) => <Icon className="h-5 w-5" strokeWidth={1.75} />

  return (
    <>
      <SidebarOverlay open={mobileOpen} onClose={onMobileClose} />

      <aside aria-label="Admin sidebar navigation" className={sidebarAsideClass(mobileOpen, collapsed, 'w-72')}>
        <SidebarBrand collapsed={collapsed} onClose={onMobileClose} byline="Powered by Shield Advisory Group" />

        <nav className="flex-1 px-3 pb-4">
          <ul className="space-y-1">
            {mainNavItems.map(({ href, label, icon: Icon, exact }) => (
              <li key={href}>
                <SidebarLink href={href} label={label} icon={icon(Icon)} active={isActive(href, exact)} collapsed={collapsed} onClick={onMobileClose} />
              </li>
            ))}
          </ul>

          <SidebarSection label="Underwriting" collapsed={collapsed} open={uwOpen} onToggle={() => setUwOpen(v => !v)}>
            {uwNavItems.map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <SidebarLink href={href} label={label} icon={icon(Icon)} active={isActive(href)} collapsed={collapsed} onClick={onMobileClose} />
              </li>
            ))}
          </SidebarSection>

          <SidebarSection label="Advisor" collapsed={collapsed} open={advOpen} onToggle={() => setAdvOpen(v => !v)}>
            {advisorNavItems.map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <SidebarLink
                  href={href}
                  label={label}
                  icon={icon(Icon)}
                  // New funding has its own row below, so it must not light up "Clients" too.
                  active={isActive(href) && !pathname?.startsWith('/admin/clients/new')}
                  collapsed={collapsed}
                  onClick={onMobileClose}
                />
              </li>
            ))}
            <li>
              <SidebarLink href="/admin/clients/new" label="New funding" icon={<span className="material-symbols-outlined !text-[20px]">add_circle</span>} active={pathname === '/admin/clients/new'} collapsed={collapsed} onClick={onMobileClose} />
            </li>
            <li>
              <SidebarLink href="/admin/clients/new/speed" label="Fast funding" icon={<span className="material-symbols-outlined !text-[20px]">bolt</span>} active={pathname === '/admin/clients/new/speed'} collapsed={collapsed} onClick={onMobileClose} />
            </li>
          </SidebarSection>
        </nav>

        <SidebarSignOut collapsed={collapsed} onSignOut={handleSignOut} />
      </aside>

      <SidebarCollapseToggle
        collapsed={collapsed}
        expandedWidth={288}
        storageKey="sidebar_collapsed_admin"
        onToggle={onToggleCollapsed}
      />
    </>
  )
}
