// Copied from frontend/wallet/lib/v2/config.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Where the v2 wallet contracts live, and whether this build offers the test
 * page for them.
 *
 * v2 is the quantum-ready wallet: OpenZeppelin's smart account with a passkey
 * and an ML-DSA-65 key that must both sign, private accounts with keys of
 * their own (docs/adr/0007-private-accounts.md) and allowances with a spending
 * limit (docs/adr/0008-allowances.md). It is on testnet only. There is no
 * mainnet entry here, so nothing in lib/v2 can reach mainnet.
 */

export type V2Deployment = {
  factory: string
  /** The wallet contract's Wasm, which every wallet the factory creates runs. */
  accountWasmHash: string
  webauthnVerifier: string
  ed25519Verifier: string
  mldsaVerifier: string
  spendingLimitPolicy: string
  /** The recipient list an allowance may carry (docs/adr/0009-recipient-allowlist.md). */
  recipientAllowlistPolicy: string
}

/** Mirrors contracts-v2/deployments.json. */
export const V2_TESTNET: V2Deployment = {
  factory: 'CC3GFER4VCPVFK6E6BHJRO3WTKYFI4E2NBOUPABL47R65ST6SLPLOOIJ',
  accountWasmHash: '35c073bdf645ce73089e92804085ae2ed3e2a79f215bf20a9c98a4a1118c91e5',
  webauthnVerifier: 'CCVDH26B5FAZJZ6AOLTJN3IQ73VJC4I3LXUCJIEH3MNHHEYAH4R7FXUO',
  ed25519Verifier: 'CCBOPMTDGUKCQLVJHOL4KVAH6PID4AYM7GZ4JLKKEEJUKTBBLJHEYNPD',
  mldsaVerifier: 'CAWZUF7MHV7BFP4ALC6XE2R3BODOXHAVSHNDNKVRQFOVS7JZERYU2RBF',
  spendingLimitPolicy: 'CBG7FI7SAMPTGHHDPELVBXX5WGKABBOGVFUZIQPMGIX5U3UXRMIN6WG6',
  recipientAllowlistPolicy: 'CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC',
}

/**
 * Whether /v2-test exists in this build. Development always has it; a
 * production build needs `NEXT_PUBLIC_V2_TEST=1`. `production` is a parameter
 * so tests can ask both ways.
 */
export function isV2TestOffered(
  production: boolean = process.env.NODE_ENV === 'production',
  flag: string | undefined = process.env.NEXT_PUBLIC_V2_TEST,
): boolean {
  const on = flag?.trim().toLowerCase()
  return !production || on === '1' || on === 'true'
}
