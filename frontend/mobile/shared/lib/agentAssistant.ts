/**
 * What the assistant on Veil's server and the app say to each other
 * (frontend/wallet/lib/agentAssistant.ts, which runs on the server alone).
 * shared/__tests__/copyShared.test.ts checks that these are its own words.
 */
import type { SHOP_NAMES } from './v2/agentLimits';

export type ShopName = (typeof SHOP_NAMES)[number];
export type Refusal = 'not-listed' | 'over-limit' | 'wrong-key' | 'no-key'
export type BuyOutcome =
  | { outcome: 'bought'; item: string; transaction: string; feeXlm: number | null }
  | { outcome: 'refused'; refusal: Refusal }
  | { outcome: 'failed'; error: string }
export type BuyResult = BuyOutcome & { id: string }
export type BuyCall = { id: string; shop: ShopName }
