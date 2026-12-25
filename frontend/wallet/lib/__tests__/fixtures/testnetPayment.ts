/** A stand-in for a network's RPC when a W address is paid, and what reads the bytes that were sent to it. Testnet's, unless another passphrase is given. */
import { Contract, Keypair, Networks, SorobanDataBuilder, Transaction, hash, xdr } from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'

/** An address inside a contract call: SCV_ADDRESS, then the kind and what it holds. */
export const plainIn = (address: string) => Buffer.concat([Buffer.from([0, 0, 0, 18, 0, 0, 0, 1]), new Contract(decodeMuxedContract(address)!.contract).address().toBuffer()])
export function muxedIn(address: string): Buffer {
  const id = Buffer.alloc(8)
  id.writeBigUInt64BE(decodeMuxedContract(address)!.id)
  return Buffer.concat([Buffer.from([0, 0, 0, 18, 0, 0, 0, 5]), id, new Contract(decodeMuxedContract(address)!.contract).address().toBuffer()])
}
export const times = (bytes: Buffer, part: Buffer) => bytes.toString('hex').split(part.toString('hex')).length - 1
/** `bytes` with the plain contract back in the W address's place, which the Stellar SDK can read. */
export const toPlain = (bytes: Buffer, address: string) =>
  Buffer.from(bytes.toString('hex').replaceAll(muxedIn(address).toString('hex'), plainIn(address).toString('hex')), 'hex')

export const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })

/** What the RPC found out about a transfer: what it reads and writes, and that the payer must agree to it. */
export function simulateTransfer(transaction: string) {
  const tx = new Transaction(transaction, Networks.TESTNET)
  const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
  const balance = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: call.contractAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), call.args()[1]]),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  )
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
      subInvocations: [],
    }),
  })
  return {
    transactionData: new SorobanDataBuilder().setReadWrite([balance]).setResources(200_000, 144, 368).setResourceFee(15_000).build().toXDR('base64'),
    minResourceFee: '15000',
    results: [{ auth: [auth.toXDR('base64')], xdr: xdr.ScVal.scvVoid().toXDR('base64') }],
    events: [],
    latestLedger: 100,
  }
}

/** The ledger's entry for the account in `ledgerKey`, whose last transaction was number 41. */
export const accountEntry = (ledgerKey: string, stroops = '100000000000') =>
  xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: xdr.LedgerKey.fromXDR(ledgerKey, 'base64').account().accountId(),
      balance: xdr.Int64.fromString(stroops),
      seqNum: xdr.Int64.fromString('41') as never,
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: new xdr.AccountEntryExt(0),
    }),
  ).toXDR('base64')

/** What was sent to `address` by `from`, as the Stellar SDK reads it with the plain contract back in. Its signature is checked over the bytes with the W address in them. */
export function readSent(bytes: Buffer, address: string, from: string, passphrase: string = Networks.TESTNET) {
  const unsigned = bytes.subarray(4, -76)
  expect(bytes.subarray(-76, -72).toString('hex')).toBe('00000001')
  const digest = hash(Buffer.concat([hash(Buffer.from(passphrase)), Buffer.from([0, 0, 0, 2]), unsigned]))
  expect(Keypair.fromPublicKey(from).verify(digest, bytes.subarray(-64))).toBe(true)
  return { digest: digest.toString('hex'), tx: new Transaction(toPlain(bytes, address).toString('base64'), passphrase) }
}
