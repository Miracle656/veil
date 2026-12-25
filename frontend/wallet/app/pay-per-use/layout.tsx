/**
 * Wraps this route in the shared app shell, like every other screen. Without
 * it the page had no menu and looked like a different product.
 */
import type { ReactNode } from 'react'

import { AppShell } from '@/components/AppShell'

export default function RouteLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>
}
