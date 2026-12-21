# Deliberate browser privacy proof (testnet only)

This is **not** part of `playwright test` or the wallet E2E workflow. It is a
standalone, explicitly gated Chromium driver. There are no automatic retries of
registration or payment actions. It uses the real SDK, WASM, encrypted OPFS,
prover workers, circuit files, public registry and pool. No chain responses are
mocked.

Scope: disposable Ed25519 testnet accounts supplied through the SDK's signer
interface, **not Veil passkey onboarding, PRF recovery, the Next.js privacy UI,
or the production `lib/privacy/client.ts` adapter**. A successful run must not
be presented as proof of those paths. The local HTML is a test driver rather
than an alternative wallet. Never use an existing wallet or mainnet secrets.

## The SDK and deployment it runs

The wallet's own dependency, `stellar-private-payments@0.5.0` from npm, against
the testnet deployment it was released for. `sdk-files.json` pins all 90 files
of the package, and the runner checks every one before it starts Chromium or
funds an account. `deployments.json` and `circuits.json` are upstream's, copied
whole. [`SDK_PIN.md`](SDK_PIN.md) records where each comes from.

The harness uses a memory-only database key. The wallet derives a recoverable
one (`lib/privacy/storage.ts`), which this driver does not test.

## Install

Use Node 20+ and run plain npm commands in `frontend/wallet`:

```bash
npm ci
npx playwright install chromium
node --test e2e-live/privacy/safety.test.mjs e2e-live/privacy/verify-chain.test.mjs
```

If the runner reports that the SDK contents differ, do not disable the check:
re-pin the SDK, the deployment and the circuits together, in one change with
`lib/privacy/config.ts`.

## Run once deliberately

```bash
SPP_LIVE_TESTNET=1 node e2e-live/privacy/run.mjs
```

Evidence goes to `e2e-live/privacy/results/`, or to `SPP_EVIDENCE_DIR`. Set
`SPP_HEADED=1` to watch Chromium, and `SPP_SDK_ROOT` (an absolute path) to run
another copy of the same release.

The driver checks the testnet passphrase and SDK/circuit integrity, initializes
two isolated browser storage partitions, prepares only `policy_tx_2_2_B` and
`keyOwnership` through the public `ProverBridge.prepareCircuits()` API, syncs
both, then funds two new G accounts with Friendbot. It clicks controls to register
both accounts, shield 5 XLM, send 2 XLM privately, and unshield 1 XLM from the recipient back to their
own G account. Amounts are bigint base units. Pool and network fees apply.

The browser's encrypted database key and signer secrets live only in memory.
Closing the driver destroys that test session; it is **not** a backup/recovery
test. A failed run may leave testnet notes in its disposable accounts. Do not
use real assets, reuse an existing account, or blindly rerun a failed payment.

## Evidence and failure handling

`evidence.json` records the full public addresses, every returned transaction
hash (including hashes returned by failed multi-step operations), timestamps,
private balances, public balance checks and independent RPC confirmations.
Screenshots show each clicked action. No traces, signer secrets or database keys
are exported. Generated results are gitignored; only reviewed public evidence
from a completed run should be copied into `docs/`.

If an action fails, inspect `evidence.json` and look up every recorded hash first.
A timeout or failed fetch is not proof that a transaction was never submitted.
The driver stops instead of automatically repeating money-moving operations.
A run is successful only when its status is `completed`, all three payment
actions returned successful results, all recorded hashes independently confirm,
and the recipient's public XLM balance increases after unshielding. The read-only
verifier also checks signed `transact` calls against the expected pool and
signers, real shield/unshield native-token transfer events, and the absence of
a public token transfer during private send.

To re-check a completed evidence file without funding or signing:

```bash
node e2e-live/privacy/verify-chain.mjs /absolute/path/to/evidence.json
```

RPC transaction retention limits apply. The checked-in completed run and its
full hashes are in [`docs/PRIVACY_E2E.md`](../../../../docs/PRIVACY_E2E.md).

A source build, a successful sync, a registration transaction, a screenshot, or
a green mocked unit test alone is **not** shield/send/unshield evidence.
