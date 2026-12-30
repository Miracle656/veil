/** What Stellar itself says: the transactions the pages showed, and the price guard's answer on mainnet. */
import { Account, Contract, Networks, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'

const HORIZON = 'https://horizon-testnet.stellar.org'

/** The same guard and the same public RPC as in the README. */
const GUARD = 'CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ'
const MAINNET_RPC = 'https://mainnet.sorobanrpc.com'
/** The account nobody holds the key of. A read needs an address to ask from, and sends nothing. */
const NOBODY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const ORACLES = ['Reflector', 'RedStone', 'Chainlink']

export const explorerUrl = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`

/**
 * Looks a transaction up on Horizon. One that has just gone through can take some seconds to be there.
 * @param {string} hash
 * @returns {Promise<{ ok: boolean, said: string }>}
 */
export async function findTransaction(hash, { ask = fetch, tries = 8, pauseMs = 2000 } = {}) {
  let said = 'not found on Stellar'
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((next) => setTimeout(next, pauseMs))
    try {
      const answer = await ask(`${HORIZON}/transactions/${hash}`, { signal: AbortSignal.timeout(15_000) })
      if (answer.ok) {
        const { successful, ledger } = await answer.json()
        return { ok: successful, said: `${successful ? 'in' : 'FAILED in'} ledger ${ledger}` }
      }
      said = answer.status === 404 ? 'not found on Stellar' : `Horizon answered ${answer.status}`
    } catch (error) {
      said = `Horizon did not answer (${error.name})`
    }
  }
  return { ok: false, said }
}

/** Asks the guard on mainnet for Bitcoin's price, with each oracle's own reading. */
export async function readGuard() {
  const bitcoin = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol('BTC')])
  const question = new TransactionBuilder(new Account(NOBODY, '0'), { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(new Contract(GUARD).call('inspect', bitcoin))
    .setTimeout(30)
    .build()
  const answer = await new rpc.Server(MAINNET_RPC).simulateTransaction(question)
  if (!answer.result) throw new Error(`The guard did not answer: ${answer.error ?? 'no result'}`)
  return sayGuard(scValToNative(answer.result.retval))
}

/** @param {{ verdict: [string], price?: bigint, readings: [string, bigint?, bigint?][] }} inspected */
export function sayGuard({ verdict, price, readings }) {
  const dollars = (value) => `$${(Number(value) / 1e14).toFixed(2)}`
  const each = readings.map(([state, value], i) =>
    [ORACLES[i], value !== undefined && dollars(value), state !== 'Fresh' && `(${state.toLowerCase()})`].filter(Boolean).join(' '),
  )
  return `Bitcoin: ${price ? dollars(price) : 'no price'} (${verdict[0]}). ${each.join(', ')}.`
}
