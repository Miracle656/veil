/** What is said of a transaction that failed or was refused. Real transactions, no network. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Account, Asset, Contract, Keypair, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk'

import { perpsErrorMessage } from '../perps'
import { FAILED_MESSAGE, NOT_SENT_MESSAGE, STORAGE_COST_ROSE_MESSAGE, failedOnLedger, notSent, refused, technicalDetail } from '../txFailed'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { sendAndWait } from '../walletInvoke'

const payer = Keypair.random()
const callOn = (networkPassphrase: string, fee = '100') =>
  new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee, networkPassphrase })
    .addOperation(new Contract(StrKey.encodeContract(Buffer.alloc(32, 7))).call('close'))
    .setTimeout(90)
    .build()

/** The same answer, for one that went out in a fee bump: its own result is inside the bump's. */
const inFeeBump = (result: xdr.TransactionResult, code: 'txFeeBumpInnerFailed') =>
  new xdr.TransactionResult({
    feeCharged: result.feeCharged(),
    result: xdr.TransactionResultResult[code](
      new xdr.InnerTransactionResultPair({
        transactionHash: Buffer.alloc(32, 1),
        result: new xdr.InnerTransactionResult({
          feeCharged: xdr.Int64.fromString('0'),
          // The same bytes, of the type an inner result has.
          result: xdr.InnerTransactionResultResult.fromXDR(result.result().toXDR()),
          ext: new xdr.InnerTransactionResultExt(0),
        }),
      }),
    ),
    ext: new xdr.TransactionResultExt(0),
  })

/** The answer the network gave on testnet when a perps position was closed: what ran out was the refundable part. */
const failedWith = (code: xdr.InvokeHostFunctionResult) =>
  ({
    status: 'FAILED',
    resultXdr: new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('3793407'),
      result: xdr.TransactionResultResult.txFailed([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(code))]),
      ext: new xdr.TransactionResultExt(0),
    }),
  })

beforeEach(() => void jest.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => jest.restoreAllMocks())

// Breaks: "Transaction failed: FAILED (resultXdr: AAAA…)" on the perps page.
it('says a failed transaction in words: that nothing moved, and what to do', async () => {
  const rpc = {
    sendTransaction: async () => ({ status: 'PENDING', hash: 'f'.repeat(64) }),
    getTransaction: async () => failedWith(xdr.InvokeHostFunctionResult.invokeHostFunctionInsufficientRefundableFee()),
  } as unknown as Parameters<typeof sendAndWait>[0]
  const err = await sendAndWait(rpc, callOn(Networks.TESTNET), 'test').catch((e: unknown) => e as Error)
  expect((err as Error).message).toBe(STORAGE_COST_ROSE_MESSAGE)
  expect(perpsErrorMessage((err as Error).message, technicalDetail(err))).toBe(STORAGE_COST_ROSE_MESSAGE)

  const trapped = failedWith(xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped())
  expect(failedOnLedger(trapped, 'FAILED (resultXdr: AAAA…)')).toMatchObject({ message: FAILED_MESSAGE, trapped: true })
  expect((err as { trapped?: boolean }).trapped).toBe(false)
  for (const words of [STORAGE_COST_ROSE_MESSAGE, FAILED_MESSAGE, NOT_SENT_MESSAGE]) {
    expect(words).toMatch(/did not go through.*[Nn]othing moved.*[Tt]ry again/)
    expect(words).not.toMatch(/FAILED|XDR|Error|AAAA/)
  }
})

// Breaks: a reason a person can act on is lost with the codes.
it('still finds a contract’s own reason in what the network answered', () => {
  expect(notSent('HostError: Error(Contract, #5)\n\nEvent log').message).toBe(NOT_SENT_MESSAGE)
  const refusedBefore = notSent('HostError: Error(Contract, #5)\n\nEvent log')
  expect(perpsErrorMessage(refusedBefore.message, technicalDetail(refusedBefore))).toMatch('pool cannot back')
  const onLedger = failedOnLedger({ status: 'FAILED' }, 'FAILED | sceContract=7')
  expect(perpsErrorMessage(onLedger.message, technicalDetail(onLedger))).toBe('That position is already closed.')
  expect(perpsErrorMessage('HostError: Error(Storage, MissingValue)')).not.toMatch(/Error|Storage/)
})

// Breaks: a payment is called failed when the transaction itself may be what used its number.
it('does not call a used sequence number a failure', () => {
  const answer = (name: string) => ({ hash: 'a'.repeat(64), errorResult: { result: () => ({ switch: () => ({ name }) }) } })
  expect(refused(answer('txBadSeq'))).toBeInstanceOf(UnconfirmedTransactionError)
  expect(refused(answer('txBadAuth')).message).toBe('Nothing was sent. This transaction was not signed by a key the account accepts.')
  expect(refused(answer('txSomethingNew')).message).not.toMatch(/tx_?[sS]omething/)
})

// Breaks: once a call costs more than 429 XLM on testnet and goes out in a fee bump, an open somebody overtook is not
// sent again, and a used sequence number is called a failure.
it('reads the reason inside a fee bump', () => {
  const trapped = failedWith(xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped())
  const bumped = xdr.TransactionResult.fromXDR(inFeeBump(trapped.resultXdr, 'txFeeBumpInnerFailed').toXDR())
  expect(failedOnLedger({ status: 'FAILED', resultXdr: bumped }, 'FAILED')).toMatchObject({ trapped: true })
  const badSeq = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txBadSeq(), ext: new xdr.TransactionResultExt(0),
  })
  const errorResult = xdr.TransactionResult.fromXDR(inFeeBump(badSeq, 'txFeeBumpInnerFailed').toXDR())
  expect(refused({ hash: 'a'.repeat(64), errorResult })).toBeInstanceOf(UnconfirmedTransactionError)
})

// Breaks: "too busy" is said of a payment on mainnet, or of a plain one, or does not say what the account would need.
it('says that testnet is too busy only when the account cannot pay for the call, with what it needs', () => {
  const errorResult = { result: () => ({ switch: () => ({ name: 'txInsufficientBalance' }) }) }
  const sent = { hash: 'a'.repeat(64), errorResult }
  const said = refused(sent, callOn(Networks.TESTNET, '18850000100')).message
  expect(said).toMatch(/too busy.*needs 1,886 test XLM free for the fee.*Nothing was sent, and nothing moved/)
  const pay = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: payer.publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(90)
    .build()
  for (const tx of [callOn(Networks.PUBLIC), pay, undefined]) expect(refused(sent, tx).message).toMatch("doesn't have enough XLM")
  const badAuth = { ...sent, errorResult: { result: () => ({ switch: () => ({ name: 'txBadAuth' }) }) } }
  expect(refused(badAuth, callOn(Networks.TESTNET)).message).toMatch('not signed by a key')
})
