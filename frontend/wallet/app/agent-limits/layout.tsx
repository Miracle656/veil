/**
 * Wraps the agent limits screen in the shared app shell, like the DeFi screens
 * that link to it (see app/defi/layout.tsx).
 */
import type { ReactNode } from 'react'

import { AppShell } from '@/components/AppShell'

export default function RouteLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>
}
