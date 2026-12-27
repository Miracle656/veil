/** The last look at a swap before it is signed: the one that was shown, and none other. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Account, Address, Asset, Contract, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk'

import { checkSwap, leastOf } from '../swapCheck'

const me = Keypair.random().publicKey()
const other = Keypair.random().publicKey()
const real = new Asset('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')
const pays = 100_000_000n
const LEAST = 19_900_000n
const expected = { account: me, paid: Asset.native(), pays, got: real, least: LEAST, networkPassphrase: Networks.PUBLIC }
const from = (fee: string, ...operations: xdr.Operation[]) => {
  const builder = new TransactionBuilder(new Account(me, '1'), { fee, networkPassphrase: Networks.PUBLIC })
  operations.forEach((one) => builder.addOperation(one))
  return builder.setTimeout(60).build()
}

const exchange = (change: Partial<Parameters<typeof Operation.pathPaymentStrictSend>[0]> = {}) =>
  Operation.pathPaymentStrictSend({ destination: me, sendAsset: Asset.native(), sendAmount: '10', destAsset: real, destMin: '1.99', path: [], ...change })

it('a payment on Stellar’s own exchange', () => {
  expect(() => checkSwap(from('100', exchange()), expected)).not.toThrow()
  for (const operations of [
    [Operation.payment({ destination: other, asset: Asset.native(), amount: '4990' })],
    [exchange({ destination: other })],
    [exchange({ sendAmount: '10.0000001' })],
    [exchange({ destAsset: new Asset('USDC', other) })],
    [exchange({ destMin: '1.98' })],
    [exchange({ source: other })],
    [exchange(), Operation.payment({ destination: other, asset: Asset.native(), amount: '1' })],
  ]) expect(() => checkSwap(from('100', ...operations), expected)).toThrow('not the one shown')
})

it('a payment on Stellar’s own exchange with Soroswap’s fee beside it: the two together are the sum that was shown', () => {
  const fee = (change: Partial<Parameters<typeof Operation.payment>[0]> = {}) => Operation.payment({ destination: other, asset: Asset.native(), amount: '0.01', ...change })
  const most = exchange({ sendAmount: '9.99' })
  expect(() => checkSwap(from('200', most, fee()), expected)).not.toThrow()
  for (const operations of [
    [exchange(), fee()],
    [exchange({ sendAmount: '9.9' }), fee({ amount: '0.1' })],
    [most, fee({ asset: real })],
    [exchange({ sendAmount: '9.98' }), fee(), fee()],
    [most, fee({ source: other })],
    [fee(), most],
    [most, Operation.setOptions({ signer: { ed25519PublicKey: other, weight: 1 } })],
    [exchange({ sendAmount: '9.99', destMin: '1.98' }), fee()],
    [exchange({ sendAmount: '9' })],
  ]) expect(() => checkSwap(from('200', ...operations), expected)).toThrow('not the one shown')
})

// As two swaps on mainnet had it on 25 December 2026, with the names changed.
const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH'
const AGGREGATOR = 'CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4'
const [paid, got] = [Asset.native().contractId(Networks.PUBLIC), real.contractId(Networks.PUBLIC)]
const address = (text: string) => new Address(text).toScVal()
const units = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const invocation = (contract: string, name: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: name, args })),
    subInvocations: subs,
  })
const call = (contract: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[], fee = '40000', name = 'swap_exact_tokens_for_tokens') =>
  from(fee, Operation.invokeContractFunction({
    contract,
    function: name,
    args,
    auth: [new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: invocation(contract, name, args, subs) })],
  }))
const transfer = (amount: bigint, { asset = paid, name = 'transfer' } = {}) => invocation(asset, name, [address(me), address(ROUTER), units(amount)])

it('a call of the router', () => {
  const routed = ({ contract = ROUTER, to = me, least = LEAST, path = [paid, got], moves = pays, asset = paid, name = 'transfer', fee = '40000' } = {}) =>
    call(contract, [units(pays), units(least), nativeToScVal(path.map((one) => new Address(one))), address(to), nativeToScVal(1_800_000_000n, { type: 'u64' })], [transfer(moves, { asset, name })], fee)
  expect(() => checkSwap(routed(), expected)).not.toThrow()
  for (const wrong of [{ to: other }, { least: LEAST - 2n }, { path: [paid, paid] }, { path: [got, paid] }, { moves: pays + 1n }, { asset: got }, { name: 'approve' }, { contract: got }]) {
    expect(() => checkSwap(routed(wrong), expected)).toThrow('not the one shown')
  }
  expect(() => checkSwap(routed({ fee: '10000001' }), expected)).toThrow('network fee')
})

it('a call through several exchanges at once, and a call of something else', () => {
  const several = ({ user = me, into = got, least = LEAST, moves = 40_000_000n } = {}) =>
    call(AGGREGATOR, [address(user), address(paid), units(pays), address(into), units(least), xdr.ScVal.scvVec([]), nativeToScVal(1_800_000_000n, { type: 'u64' })],
      [invocation(ROUTER, 'swap_exact_tokens_for_tokens', [], [transfer(60_000_000n)]), transfer(moves)], '40000', 'swap_exact_in')
  expect(() => checkSwap(several(), expected)).not.toThrow()
  for (const wrong of [{ user: other }, { into: paid }, { least: LEAST - 2n }, { moves: 40_000_001n }]) expect(() => checkSwap(several(wrong), expected)).toThrow('not the one shown')
  expect(() => checkSwap(from('100', new Contract(paid).call('transfer', address(me), address(other), units(pays))), expected)).toThrow('not the one shown')
})

it('the least is the router’s own figure when that is the same but for its rounding', () => {
  expect(leastOf(20_000_001n, 50, '19900001')).toBe(19_900_001n)
  expect(leastOf(20_000_000n, 50, '10000000')).toBe(19_900_000n)
  expect(leastOf(20_000_000n, 100)).toBe(19_800_000n)
})
