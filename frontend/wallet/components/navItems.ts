/**
 * Navigation destination definitions for the Veil app shell.
 *
 * Kept in a separate file so that tests and any future tooling can import the
 * nav-item arrays without pulling in React hooks, Next.js router bindings, or
 * the Stellar SDK chain (walletStorage → network → @stellar/stellar-sdk).
 *
 * Every icon is a distinct lucide-react component.  No Unicode glyphs, no
 * duplicates, no font-coverage surprises.
 */
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowUpDown,
  BanknoteArrowDown,
  BanknoteArrowUp,
  AtSign,
  Bot,
  ChartCandlestick,
  ChartLine,
  CircleDollarSign,
  CreditCard,
  Droplets,
  KeyRound,
  Layers,
  LayoutGrid,
  ListChecks,
  House,
  Settings,
  Sprout,
  Users,
  Wallet,
  Waypoints,
  Zap,
  type LucideIcon,
} from 'lucide-react'

import { DEFI_FEATURES } from '@/lib/defiFeatures'

export type NavItem = {
  href: string
  label: string
  /** lucide-react icon component — one per destination, no duplicates. */
  Icon: LucideIcon
  badge?: string
}

/**
 * Primary navigation destinations.
 *
 * Buy with naira sits directly above Cash out: they are the two halves of the
 * naira rail and reading one without the other makes the wallet look one-way.
 */
export const NAV_MAIN: NavItem[] = [
  { href: '/dashboard', label: 'Home',           Icon: House             },
  { href: '/send',      label: 'Send',            Icon: ArrowUpRight      },
  { href: '/receive',   label: 'Receive',         Icon: ArrowDownLeft     },
  { href: '/swap',      label: 'Swap',            Icon: ArrowUpDown       },
  { href: '/buy-ngn',   label: 'Buy with naira',  Icon: BanknoteArrowDown },
  { href: '/cashout',   label: 'Cash out',        Icon: BanknoteArrowUp   },
  { href: '/earn',      label: 'Earn',            Icon: CircleDollarSign  },
  { href: '/bills',     label: 'Bills & airtime', Icon: CreditCard        },
  { href: '/dapps',     label: 'dApps',           Icon: LayoutGrid        },
  { href: '/agent',     label: 'Agent',           Icon: Bot               },
  // In the menu so someone trying it can find it: its only way in used to be
  // a link at the bottom of Settings → Assistant allowance.
  { href: '/pay-per-use', label: 'Pay per use',   Icon: Zap               },
  { href: '/names',     label: 'Names',           Icon: AtSign            },
]

export const NAV_FOOT: NavItem[] = [
  { href: '/contacts',          label: 'Contacts', Icon: Users       },
  { href: '/settings/passkeys', label: 'Passkeys', Icon: KeyRound    },
  { href: '/settings',          label: 'Settings', Icon: Settings    },
]

/**
 * Only offered where the multisig contract is actually installed (#672). It
 * goes in the footer group rather than NAV_MAIN because it is an advanced,
 * occasional flow. Uses Wallet rather than the ◈ glyph that was duplicated
 * between /dapps and /multisig in the old icon-only strip.
 */
export const NAV_MULTISIG: NavItem = {
  href: '/multisig',
  label: 'Multisig',
  Icon: Wallet,
}

/**
 * The DeFi group, shown only in DeFi mode (lib/walletMode.ts) between the
 * primary destinations and the footer. Basic mode keeps NAV_MAIN exactly as it
 * was. Liquidity pools already existed but had no menu entry; the rest are the
 * DeFi screens from lib/defiFeatures.ts, in the same order.
 */
export const NAV_DEFI: NavItem[] = [
  { href: '/defi',              label: 'DeFi overview',   Icon: Layers           },
  { href: '/defi/perps',        label: 'Perps',           Icon: ChartCandlestick },
  { href: '/defi/stocks',       label: 'Stocks',          Icon: ChartLine        },
  { href: '/defi/yield',        label: 'Yield',           Icon: Sprout           },
  { href: '/defi/cross-chain',  label: 'Cross-chain',     Icon: Waypoints        },
  { href: '/defi/agent-limits', label: 'Agent limits',    Icon: ListChecks       },
  { href: '/pools',             label: 'Liquidity pools', Icon: Droplets         },
]

/**
 * Whether a path is a DeFi screen: anything the DeFi menu opens, or the screen
 * that does the job for one of its entries. Switching to Basic on one goes
 * home, also where Basic has its own way in, such as Liquidity pools.
 */
export function isDefiScreen(pathname: string): boolean {
  const screens = [...NAV_DEFI.map(({ href }) => href), ...DEFI_FEATURES.map(({ works }) => works?.href)]
  return screens.some((href) => href !== undefined && (pathname === href || pathname.startsWith(`${href}/`)))
}
