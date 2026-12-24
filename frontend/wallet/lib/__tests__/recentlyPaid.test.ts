import type { TxRecord } from '@/components/TxDetailSheet'
import { recentlyPaid } from '../recentlyPaid'

let at = 1_000
/** One row of the history. They are listed newest first, as Activity has them. */
const row = (type: TxRecord['type'], counterparty: string, hash?: string): TxRecord => {
  at -= 1
  return { id: String(at), type, amount: '1', asset: 'XLM', counterparty, timestamp: at, hash }
}

describe('recentlyPaid', () => {
  it('lists each person once, the last paid first, and nobody who only paid this wallet', () => {
    const rows = [row('sent', 'Ada', 'a'), row('received', 'Bayo', 'b'), row('sent', 'Chi', 'c'), row('sent', 'Ada', 'd'), row('swapped', 'Stellar DEX', 'e')]
    expect(recentlyPaid(rows)).toEqual(['Ada', 'Chi'])
  })

  it('leaves out the fee that went with a payment', () => {
    const rows = [row('sent', 'Veil fees', 'a'), row('sent', 'Ada', 'a'), row('sent', 'Veil fees', 'b'), row('sent', 'Chi', 'b')]
    expect(recentlyPaid(rows)).toEqual(['Ada', 'Chi'])
  })

  it('stops at three', () => {
    expect(recentlyPaid(['a', 'b', 'c', 'd'].map((who) => row('sent', who)))).toEqual(['a', 'b', 'c'])
  })

  // Breaks: the wallet behind a deposit address is paid again, and does not know by whom.
  it('leaves a contract out that only the indexer named, until Horizon has named it with its number', () => {
    const C = 'C'.repeat(56), W = 'W'.repeat(69), G = 'G'.repeat(56)
    const indexed = (counterparty: string) => ({ ...row('sent', counterparty, counterparty), id: `w-${at}` })
    expect(recentlyPaid([indexed(C), indexed(G)])).toEqual([G])
    expect(recentlyPaid([row('sent', W, 'a'), row('sent', C, 'b')])).toEqual([W, C])
  })
})
