/**
 * Small pieces shared by the Agent limits screen's panels (app/agent-limits).
 */
import { BookOpen, Coffee, ShoppingBasket, Store, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { Pill } from '@/components/ui/primitives'

const ICONS: Record<string, LucideIcon> = { Cafe: Coffee, Bookshop: BookOpen, Market: ShoppingBasket }

export function ShopIcon({ name }: { name: string }) {
  const Icon = ICONS[name] ?? Store
  return <Icon size={22} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
}

/** A button for one action of the screen. Only one runs at a time, so every other waits. */
export function Act({
  id,
  busy,
  onClick,
  children,
  label,
  variant,
  disabled = false,
  className,
}: {
  id: string
  /** The action running now, if any. */
  busy: string | null
  onClick?: () => void
  children: ReactNode
  /** Its name for a screen reader, when its words alone do not say to what. Starts with those words. */
  label?: string
  variant?: 'primary' | 'ghost'
  disabled?: boolean
  className?: string
}) {
  return (
    <Pill variant={variant} label={busy === id ? undefined : label} disabled={disabled || busy !== null} onClick={onClick} className={className}>
      {busy === id ? 'Working…' : children}
    </Pill>
  )
}
