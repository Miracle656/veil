import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { V2_TESTNET, isV2TestOffered } from '../config'

describe('v2 test page settings', () => {
  // Breaks: the test page ships to every visitor of the production wallet.
  it('is off in a production build unless the flag is set', () => {
    expect(isV2TestOffered(true, undefined)).toBe(false)
    expect(isV2TestOffered(true, '')).toBe(false)
    expect(isV2TestOffered(true, '0')).toBe(false)
    expect(isV2TestOffered(true, '1')).toBe(true)
    expect(isV2TestOffered(true, ' TRUE ')).toBe(true)
  })

  it('is always there in development', () => {
    expect(isV2TestOffered(false, undefined)).toBe(true)
  })

  // Breaks: the page talks to contracts other than the ones that were tested and recorded.
  it('uses the addresses recorded in contracts-v2/deployments.json', () => {
    const recorded = JSON.parse(
      readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'contracts-v2', 'deployments.json'), 'utf8'),
    )
    expect(Object.keys(recorded).filter((k) => !k.startsWith('_'))).toEqual(['testnet'])
    expect(V2_TESTNET).toEqual({
      factory: recorded.testnet.factory,
      accountWasmHash: recorded.testnet.account_wasm_hash,
      webauthnVerifier: recorded.testnet.webauthn_verifier,
      ed25519Verifier: recorded.testnet.ed25519_verifier,
      mldsaVerifier: recorded.testnet.mldsa_verifier,
      spendingLimitPolicy: recorded.testnet.spending_limit_policy,
      recipientAllowlistPolicy: recorded.testnet.recipient_allowlist_policy,
    })
  })
})
