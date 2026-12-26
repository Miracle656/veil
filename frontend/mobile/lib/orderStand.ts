/**
 * How something that was bought stands: airtime paid from this wallet, or XLM paid in
 * naira. It is read by the one reader that the website has too.
 */
export { isPurchaseOver, purchaseOutcome, purchaseStand, type PurchaseStand } from '../shared/lib/nairaOrderState';
