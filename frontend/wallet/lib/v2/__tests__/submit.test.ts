/**
 * @jest-environment node
 */

import { Account, Asset, Keypair, Networks, SorobanDataBuilder, rpc, xdr } from '@stellar/stellar-sdk'

import { MAY_BE_IN, contractErrors, gotNoAnswer, submitThrough, withAnswerLimit } from '../submit'

const diagnostic = (topics: xdr.ScVal[], inSuccessfulContractCall = false) =>
  new xdr.DiagnosticEvent({
    inSuccessfulContractCall,
    event: new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: null,
      type: xdr.ContractEventType.diagnostic(),
      body: new xdr.ContractEventBody(0, new xdr.ContractEventV0({ topics, data: xdr.ScVal.scvVoid() })),
    }),
  })

const errorEvent = (error: xdr.ScError) => diagnostic([xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(error)])

describe('contractErrors', () => {
  // Breaks: a policy's refusal inside the wallet's signature check reads as a bare auth failure.
  it('lists the contract errors in the events, oldest first, once each', () => {
    const events = [
      diagnostic([xdr.ScVal.scvSymbol('fn_call'), xdr.ScVal.scvSymbol('enforce')]),
      errorEvent(xdr.ScError.sceContract(4203)),
      errorEvent(xdr.ScError.sceContract(4203)),
      errorEvent(xdr.ScError.sceAuth(xdr.ScErrorCode.scecInvalidAction())),
      errorEvent(xdr.ScError.sceContract(3003)),
    ]
    expect(contractErrors(events)).toEqual(['Error(Contract, #4203)', 'Error(Contract, #3003)'])
  })

  it('ignores events that are not errors, and errors that are not a contract’s', () => {
    const events = [
      diagnostic([xdr.ScVal.scvSymbol('log')]),
      diagnostic([xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvU32(4203)]),
      errorEvent(xdr.ScError.sceBudget(xdr.ScErrorCode.scecExceededLimit())),
    ]
    expect(contractErrors(events)).toEqual([])
    expect(contractErrors([])).toEqual([])
  })
})

describe('a node that does not answer', () => {
  const noAnswer = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })
  const payer = Keypair.random()
  const call = { contract: Asset.native().contractId(Networks.TESTNET), fn: 'decimals', args: [] }
  const server = (own: object) =>
    ({
      getAccount: async () => new Account(payer.publicKey(), '1'),
      simulateTransaction: async () => ({ _parsed: true, latestLedger: 1, minResourceFee: '100', transactionData: new SorobanDataBuilder(), result: { auth: [], retval: xdr.ScVal.scvVoid() }, events: [] }),
      sendTransaction: async () => ({ status: 'PENDING', hash: 'aa' }),
      ...own,
    }) as unknown as rpc.Server
  const submit = (own: object) => submitThrough(server(own), Networks.TESTNET, payer, call)

  // Breaks: a dropped connection leaves "Adding…" on the page for minutes.
  it('is given up on after 20 seconds', () => {
    const { httpClient } = withAnswerLimit(new rpc.Server('https://rpc.example')) as unknown as { httpClient: { defaults: { timeout: number } } }
    expect(httpClient.defaults.timeout).toBe(20_000)
  })

  // Breaks: a call that may have gone through is called failed, and is made twice.
  it('once a call is sent, leaves open how it ended', async () => {
    await expect(submit({ sendTransaction: async () => Promise.reject(noAnswer()) })).rejects.toThrow(MAY_BE_IN)
    await expect(submit({ pollTransaction: async () => Promise.reject(noAnswer()) })).rejects.toThrow(MAY_BE_IN)
    await expect(submit({ pollTransaction: async () => ({ status: 'NOT_FOUND' }) })).rejects.toThrow(MAY_BE_IN)
    await expect(submit({ pollTransaction: async () => ({ status: 'FAILED' }) })).rejects.toThrow('did not succeed')
  })

  it('before that, is told from any other error', async () => {
    const error = await submit({ getAccount: async () => Promise.reject(noAnswer()) }).catch((e: unknown) => e)
    expect(gotNoAnswer(error)).toBe(true)
    expect(gotNoAnswer(new Error('Account not found'))).toBe(false)
  })
})
