/**
 * Wraps the DeFi screens in the shared app shell, like every other section
 * (see app/pools/layout.tsx). The screens are reachable in either mode; DeFi
 * mode (lib/walletMode.ts) only decides whether the menu and home screen
 * offer them.
 */
import type { ReactNode } from 'react'

import { AppShell } from '@/components/AppShell'

export default function RouteLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>
}
