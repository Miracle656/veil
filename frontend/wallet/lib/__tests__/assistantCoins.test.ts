/** What the assistant proposes: the page and the server know the same coins, each by its issuer, and refuse the rest in the same words. */
import { readFileSync } from 'fs'
import { join } from 'path'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import * as page from '@veil/agent-review'

import * as server from '../../../../packages/agent/src/txReview'
import { ASSET_REGISTRY, EURC_MAINNET_ISSUER, USDC_MAINNET_ISSUER, USDC_TESTNET_ISSUER } from '../assets'

const me = Keypair.random().publicKey()
const other = Keypair.random().publicKey()
const swapInto = (coin: Asset, network: string) =>
  new TransactionBuilder(new Account(me, '1'), { fee: '100', networkPassphrase: network })
    .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '900', destAsset: coin, destMin: '400', destination: me, path: [] }))
    .setTimeout(60).build().toXDR()
const said = (coin: Asset, network: string) => [page, server].map(({ reviewProposedTransaction, proposalRefusal }) => {
  const review = reviewProposedTransaction(swapInto(coin, network), network)
  return proposalRefusal(review as never, me)
})

it.each([
  ['USDC on mainnet', new Asset('USDC', USDC_MAINNET_ISSUER), Networks.PUBLIC],
  ['EURC on mainnet', new Asset('EURC', EURC_MAINNET_ISSUER), Networks.PUBLIC],
  ['USDC on testnet', new Asset('USDC', USDC_TESTNET_ISSUER), Networks.TESTNET],
])('%s can be approved', (_, coin, network) => {
  expect(said(coin, network)).toEqual([null, null])
})

it.each([
  ['a coin of the same name from somebody else', new Asset('USDC', other), Networks.PUBLIC],
  ['a coin that is on mainnet alone', new Asset('EURC', EURC_MAINNET_ISSUER), Networks.TESTNET],
  ['a coin that is on no list', new Asset('HELLO', other), Networks.TESTNET],
])('%s cannot, and its whole issuer is named', (_, coin, network) => {
  const [on, off] = said(coin, network)
  expect(on).toContain(`a coin that Veil does not know: ${coin.getCode()} from ${coin.getIssuer()}`)
  expect(off).toBe(on)
})

it('every coin on the list is known to both', () => {
  for (const { code, issuer } of Object.values(ASSET_REGISTRY)) if (issuer && code !== 'XLM') expect(said(new Asset(code, issuer), Networks.PUBLIC)).toEqual([null, null])
})

it('the list that the page reads is this one', () => {
  const [, ...copy] = readFileSync(join(__dirname, '../../../mobile/shared/lib/assets.ts'), 'utf8').split('\n')
  expect(copy.join('\n')).toBe(readFileSync(join(__dirname, '../assets.ts'), 'utf8'))
})
