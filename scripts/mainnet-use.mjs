#!/usr/bin/env node
/**
 * How much Veil is used with real money, counted from Stellar's public ledger.
 *
 *   node scripts/mainnet-use.mjs
 *
 * Since 12 October 2026 Veil's fee goes out in the same transaction as the payment,
 * swap or new account it belongs to, and always to one account (VEIL_FEE_ACCOUNT in
 * frontend/wallet/lib/platformFee.ts). So a transaction that paid it was made with Veil.
 *
 * The count is a low one: what carries no fee, such as money received, is not in it.
 * It prints totals, never an address. Read-only, from Horizon: no key, nothing to install.
 */
import { pathToFileURL } from 'node:url';

const HORIZON = 'https://horizon.stellar.org';
export const VEIL_FEE_ACCOUNT = 'GB3JS2AJZ3FKIGVOOPXDEYYR3XOHQA474WGCYAMNFSGX6OW5HGWCKUZW';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
/** The day the fee began. The account took other payments before it. */
export const FEE_SINCE = '2026-10-12';

/** Whether a payment is at least the smallest fee Veil takes in that coin. Anybody can send an account dust. */
function isFeeSized({ asset_type, asset_code, asset_issuer, amount }) {
  if (asset_type === 'native') return Number(amount) >= 0.15;
  return asset_code === 'USDC' && asset_issuer === USDC_ISSUER && Number(amount) >= 0.02;
}

/** Totals over Horizon's payment records, each joined with its transaction. */
export function countUse(records) {
  const all = { transactions: new Set(), accounts: new Set() };
  const months = {};
  for (const record of records) {
    const { type, to, from, created_at, transaction, transaction_hash, transaction_successful } = record;
    if (type !== 'payment' || to !== VEIL_FEE_ACCOUNT || !transaction_successful) continue;
    if (created_at < FEE_SINCE || !isFeeSized(record)) continue;
    // A fee is never alone in its transaction.
    if (transaction.operation_count < 2) continue;
    const month = (months[created_at.slice(0, 7)] ??= { transactions: new Set(), accounts: new Set() });
    for (const total of [all, month]) {
      total.transactions.add(transaction_hash);
      total.accounts.add(from);
    }
  }
  const sizes = ({ transactions, accounts }) => ({ transactions: transactions.size, accounts: accounts.size });
  return {
    ...sizes(all),
    months: Object.fromEntries(Object.entries(months).sort().map(([month, total]) => [month, sizes(total)])),
  };
}

/** Every payment of the fee account back to the day the fee began, newest first. */
async function readPayments() {
  const records = [];
  let url = `${HORIZON}/accounts/${VEIL_FEE_ACCOUNT}/payments?join=transactions&order=desc&limit=200`;
  for (;;) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
    const { _embedded, _links } = await res.json();
    records.push(..._embedded.records);
    const oldest = _embedded.records.at(-1);
    if (!oldest || oldest.created_at < FEE_SINCE) return records;
    url = _links.next.href;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { transactions, accounts, months } = countUse(await readPayments());
  console.log(`Stellar mainnet, ${FEE_SINCE} to ${new Date().toISOString().slice(0, 10)}`);
  console.log(`${transactions} transactions carried Veil's fee, from ${accounts} accounts\n`);
  console.table(months);
}
