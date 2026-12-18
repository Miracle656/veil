/**
 * Wraps this route in the shared app shell, like every other screen, so Yield
 * keeps the wallet's menu.
 */
import type { ReactNode } from 'react'

import { AppShell } from '@/components/AppShell'

export default function RouteLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>
}
