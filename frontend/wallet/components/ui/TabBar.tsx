'use client'

/**
 * The bottom tab bar from the redesign: five destinations, always reachable.
 *
 * Only the tab roots get it. A pushed flow — send, receive, a settings
 * subpage, a token detail — is a task the user is meant to finish or back out
 * of, and a tab bar under it invites them to abandon it half-done.
 *
 * Narrow viewports only: above `lg` the shell already carries a persistent
 * sidebar with these five plus everything else, and a second nav bar pinned to
 * the bottom of a 1440px window is not what the design asks for.
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ArrowUpDown, Coins, House, Settings, Sparkles, type LucideIcon } from 'lucide-react'

type Tab = {
  href: string
  label: string
  Icon: LucideIcon
}

const TABS: Tab[] = [
  { href: '/dashboard', label: 'Home',     Icon: House },
  { href: '/assets',    label: 'Assets',   Icon: Coins },
  { href: '/swap',      label: 'Swap',     Icon: ArrowUpDown },
  { href: '/agent',     label: 'Agent',    Icon: Sparkles },
  { href: '/settings',  label: 'Settings', Icon: Settings },
]

/**
 * Whether `pathname` is one of the tab roots.
 *
 * Matched exactly rather than by prefix: `/settings/passkeys` is reached by
 * pushing from `/settings`, so it is a pushed flow by the same rule that
 * excludes `/send`, and `/token/XLM` must not light up a tab either.
 */
export function showsTabBar(pathname: string): boolean {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return TABS.some((tab) => tab.href === trimmed)
}

export function TabBar() {
  const pathname = usePathname() ?? ''
  if (!showsTabBar(pathname)) return null

  return (
    <nav
      aria-label="Primary"
      className="veil-tabbar"
    >
      {TABS.map(({ href, label, Icon }) => {
        const active = pathname === href
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
          >
            {/* The link's accessible name is the visible label below it, so the
                glyph is decorative to a screen reader. */}
            <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
