/**
 * The shops' paid API, for /agent-limits on testnet: each shop sells one small
 * thing for 1 XLM over x402. The buyer is a Veil v2 wallet paying under its
 * agent's allowance, so Veil's own facilitator settles it
 * (lib/x402Facilitator.ts): the reference one cannot settle such a payment yet.
 *
 * The shops are the throwaway testnet accounts /agent-limits makes for each
 * visit, so the address paid comes with the request. Whether the agent may pay
 * it is not this server's question: the wallet's own list of recipients
 * decides, on chain.
 */
import { Asset, Networks } from '@stellar/stellar-sdk'

import { X402_VERSION, type PaymentRequired, type PaymentRequirements } from './x402'

/** 1 XLM, in stroops. */
export const SHOP_PRICE_UNITS = '10000000'
export const SHOP_PRICE_XLM = 1

export const testnetXlmContract = () => Asset.native().contractId(Networks.TESTNET)

const ITEMS: Record<string, string> = {
  Cafe: "Today's special: lentil soup with warm bread.",
  Bookshop: "This week's pick: a field guide to the night sky.",
  Market: 'Fresh today: figs, mangoes and sweet potatoes.',
}

/** What a shop sells. The three shops /agent-limits makes have their own; any other gets a receipt. */
export const shopItem = (name: string) => ITEMS[name] ?? `A receipt from ${name}.`

/** A shop's name from the request, or null: 1 to 24 letters, digits, spaces or apostrophes. */
export function shopName(raw: string | null): string | null {
  const name = raw?.trim() ?? ''
  return /^[\p{L}\p{N}' ]{1,24}$/u.test(name) ? name : null
}

/** The price: 1 XLM to the shop, on testnet, with the fee paid by Veil. */
export function shopRequirement(payTo: string): PaymentRequirements {
  return {
    scheme: 'exact',
    network: 'stellar:testnet',
    amount: SHOP_PRICE_UNITS,
    asset: testnetXlmContract(),
    payTo,
    maxTimeoutSeconds: 60,
    extra: { areFeesSponsored: true },
  }
}

export function shopPaymentRequired(url: string, name: string, requirement: PaymentRequirements): PaymentRequired {
  return {
    x402Version: X402_VERSION,
    resource: { url, description: `${name}: ${shopItem(name)}`, mimeType: 'application/json' },
    accepts: [requirement],
  }
}
