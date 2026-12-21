/**
 * @jest-environment node
 */

import { xdr } from '@stellar/stellar-sdk'

import { contractErrors } from '../submit'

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
