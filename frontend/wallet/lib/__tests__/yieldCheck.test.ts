/**
 * @jest-environment node
 *
 * The last look at a mainnet pool transaction before it is signed: that it is
 * the one that was shown, and asks for the person's own authorisation alone.
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'

import { checkPoolTransaction, type ExpectedPoolCall } from '../yield/check'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC, MAINNET_XLM_CONTRACT } from '../yield/mainnet'
import { BLEND_TEST_USDC } from '../yield/testnet'

const me = Keypair.random().publicKey()
const someone = Keypair.random().publicKey()
const POOL = BLEND_FIXED_V21.id
const USDC = MAINNET_USDC.contract
const FIVE = 50_000_000n

const address = (id: string) => new Address(id).toScVal()
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const field = (name: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val })

interface Shape {
  source: string
  pool: string
  fn: string
  people: [string, string, string]
  requests: { type: number; asset: string; amount: bigint }[]
  /** The transfers the authorisation covers, as [asset, from, to, amount]. */
  transfers: [string, string, string, bigint][]
  /** Whose authorisation it is: the source account's, or an address's own. */
  signedBy: 'source' | string
  /** How many times the same authorisation is asked for. */
  entries: number
  fee: string
  operations: number
}

const deposit: Shape = {
  source: me,
  pool: POOL,
  fn: 'submit',
  people: [me, me, me],
  requests: [{ type: 0, asset: USDC, amount: FIVE }],
  transfers: [[USDC, me, POOL, FIVE]],
  signedBy: 'source',
  entries: 1,
  fee: '625602',
  operations: 1,
}
const withdrawal: Shape = { ...deposit, requests: [{ type: 1, asset: USDC, amount: FIVE }], transfers: [] }

function build(shape: Shape) {
  const args = [
    ...shape.people.map(address),
    xdr.ScVal.scvVec(
      shape.requests.map(({ type, asset, amount }) =>
        xdr.ScVal.scvMap([
          field('address', address(asset)),
          field('amount', i128(amount)),
          field('request_type', xdr.ScVal.scvU32(type)),
        ]),
      ),
    ),
  ]
  const invocation = (contract: string, fn: string, given: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
    new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: given }),
      ),
      subInvocations: subs,
    })
  const credentials =
    shape.signedBy === 'source'
      ? xdr.SorobanCredentials.sorobanCredentialsSourceAccount()
      : xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: new Address(shape.signedBy).toScAddress(),
            nonce: xdr.Int64.fromString('1'),
            signatureExpirationLedger: 1,
            signature: xdr.ScVal.scvVoid(),
          }),
        )
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: invocation(
      shape.pool,
      shape.fn,
      args,
      shape.transfers.map(([asset, from, to, amount]) => invocation(asset, 'transfer', [address(from), address(to), i128(amount)])),
    ),
  })
  const call = (new Contract(shape.pool).call(shape.fn, ...args).body().invokeHostFunctionOp() as xdr.InvokeHostFunctionOp).hostFunction()
  const builder = new TransactionBuilder(new Account(shape.source, '1'), { fee: shape.fee, networkPassphrase: Networks.PUBLIC }).setTimeout(90)
  for (let i = 0; i < shape.operations; i++) {
    builder.addOperation(Operation.invokeHostFunction({ func: call, auth: Array(shape.entries).fill(entry) }))
  }
  return builder.build()
}

const putting: ExpectedPoolCall = { action: 'put-in', pool: POOL, asset: USDC, account: me, amount: FIVE }
const taking: ExpectedPoolCall = { ...putting, action: 'take-out' }
const refused = 'The transaction was not the one shown, so it was not signed and nothing was sent.'

it('lets the deposit and the withdrawal that were shown through', () => {
  expect(() => checkPoolTransaction(build(deposit), putting)).not.toThrow()
  expect(() => checkPoolTransaction(build(withdrawal), taking)).not.toThrow()
  // Fixed V2, to take money out of.
  expect(() => checkPoolTransaction(build({ ...withdrawal, pool: BLEND_FIXED_V2.id }), { ...taking, pool: BLEND_FIXED_V2.id })).not.toThrow()
})

it.each<[string, Partial<Shape>]>([
  ['another pool', { pool: BLEND_FIXED_V2.id }],
  ['another function', { fn: 'submit_with_allowance' }],
  ['another asset', { requests: [{ type: 0, asset: MAINNET_XLM_CONTRACT, amount: FIVE }] }],
  ['testnet’s USDC', { requests: [{ type: 0, asset: BLEND_TEST_USDC.contract, amount: FIVE }] }],
  ['another amount', { requests: [{ type: 0, asset: USDC, amount: FIVE + 1n }] }],
  ['another kind of request', { requests: [{ type: 2, asset: USDC, amount: FIVE }] }],
  ['a second request', { requests: [...deposit.requests, { type: 4, asset: USDC, amount: FIVE }] }],
  ['no request', { requests: [] }],
  ['a position in someone else’s name', { people: [someone, me, me] }],
  ['someone else paying', { people: [me, someone, me] }],
  ['the money paid to someone else', { people: [me, me, someone] }],
  ['another source account', { source: someone }],
  ['an authorisation that is not the person’s own', { signedBy: someone }],
  ['the person’s authorisation, kept apart from the transaction', { signedBy: me }],
  ['two authorisations', { entries: 2 }],
  ['no authorisation listed', { entries: 0 }],
  ['a transfer of more than was shown', { transfers: [[USDC, me, POOL, FIVE + 1n]] }],
  ['a transfer to somewhere else', { transfers: [[USDC, me, someone, FIVE]] }],
  ['a transfer of something else', { transfers: [[MAINNET_XLM_CONTRACT, me, POOL, FIVE]] }],
  ['a second transfer', { transfers: [...deposit.transfers, [USDC, me, someone, 1n]] }],
  ['no transfer', { transfers: [] }],
  ['a second operation', { operations: 2 }],
])('refuses a deposit with %s', (_what, change) => {
  expect(() => checkPoolTransaction(build({ ...deposit, ...change }), putting)).toThrow(refused)
})

it('refuses a withdrawal that also moves the person’s own USDC, or pays someone else', () => {
  expect(() => checkPoolTransaction(build({ ...withdrawal, transfers: [[USDC, me, POOL, 1n]] }), taking)).toThrow(refused)
  expect(() => checkPoolTransaction(build({ ...withdrawal, people: [me, me, someone] }), taking)).toThrow(refused)
  expect(() => checkPoolTransaction(build(deposit), taking)).toThrow(refused)
})

it('refuses a network fee far above any such transaction’s', () => {
  expect(() => checkPoolTransaction(build({ ...deposit, fee: '5000000' }), putting)).not.toThrow()
  expect(() => checkPoolTransaction(build({ ...deposit, fee: '5000001' }), putting)).toThrow('The network asks 0.51 XLM for this just now, far more than usual. Nothing was sent.')
  // A withdrawal may cost more before it is refused: what is in a pool must be able to come out.
  expect(() => checkPoolTransaction(build({ ...withdrawal, fee: '5000001' }), taking)).not.toThrow()
  expect(() => checkPoolTransaction(build({ ...withdrawal, fee: '50000001' }), taking)).toThrow('The network asks 5.01 XLM')
})
