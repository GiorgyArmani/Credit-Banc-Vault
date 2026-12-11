// src/components/layout/underwriting/sidebar.tsx
'use client'

import { usePathname } from 'next/navigation'
import {
    LayoutDashboard,
    BarChart3 as ChartBarIcon,
    Search,
    Database,
    ListChecks,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import {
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
}

export function Sidebar({
    mobileOpen = false,
    onMobileClose,
    collapsed = false,
    onToggleCollapsed,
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
        { label: 'Review queue', href: '/underwriting/dashboard', icon: LayoutDashboard },
        { label: 'Bank analysis', href: '/underwriting/bank-analysis', icon: ChartBarIcon },
        { label: 'Lender match', href: '/underwriting/lender-match', icon: Search },
        { label: 'Lender database', href: '/underwriting/lender-guidelines', icon: Database },
        { label: 'Loan types', href: '/underwriting/loan-types', icon: ListChecks },
    ]

    return (
        <>
            <SidebarOverlay open={mobileOpen} onClose={onMobileClose} />

            <aside aria-label="Sidebar navigation" className={sidebarAsideClass(mobileOpen, collapsed, 'w-72')}>
                <SidebarBrand collapsed={collapsed} onClose={onMobileClose} />

                <nav className="flex-1 px-3 pb-4">
                    <ul className="space-y-1">
                        {navItems.map(({ href, label, icon: Icon }) => (
                            <li key={href}>
                                <SidebarLink
                                    href={href}
                                    label={label}
                                    icon={<Icon className="h-5 w-5" strokeWidth={1.75} />}
                                    active={pathname === href || !!pathname?.startsWith(`${href}/`)}
                                    collapsed={collapsed}
                                    onClick={onMobileClose}
                                />
                            </li>
                        ))}
                    </ul>
                </nav>

                <SidebarSignOut collapsed={collapsed} onSignOut={handleSignOut} />
            </aside>

            <SidebarCollapseToggle
                collapsed={collapsed}
                expandedWidth={288}
                storageKey="sidebar_collapsed_uw"
                onToggle={onToggleCollapsed}
            />
        </>
    )
}
