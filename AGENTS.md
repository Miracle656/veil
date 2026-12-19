# AGENTS.md

Veil is a passkey smart wallet on Stellar. The v1 wallet is live on mainnet.
The v2 wallet (an OpenZeppelin smart account that needs a passkey and an
ML-DSA-65 key) and all of the Stellar Hacks: Full Orbit work run on testnet.
README.md is the source of truth for what was built, its proof on chain, and
what existed before 14 December 2026: read its "Built for Full Orbit" section
before you assess or change any of that work.

## Where things are

- `frontend/wallet/`: the web wallet (Next.js). The testnet pages are
  `app/agent-limits`, `app/v2-test`, `app/pay-per-use` and
  `app/receive/other-chain`, with their routes under `app/api/`.
- `frontend/wallet/lib/v2/`: the v2 wallet's client: testnet contract ids
  (`config.ts`), the fee payer and its policy, agent limits.
- `contracts-v2/`: the v2 wallet's contracts, one crate each.
  `recipient-allowlist-policy` is hackathon work.
- `contracts-defi/price-guard/`: the SEP-40 price guard.
- `contracts-defi/perps/`: the perps market the guard prices, one contract
  per market (XLM, BTC and ETH on testnet), traded by the web wallet's
  `app/perps` through `lib/perps.ts`.
- `contracts/`: the v1 contracts, deployed on mainnet and not upgradeable.
- `sdk/`: invisible-wallet-sdk. `scripts/v2-testnet-e2e.ts` runs the v2
  contracts end to end on testnet with a software key.
- `docs/`: one document per feature, each recording its testnet run with full
  transaction hashes. Design records are in `docs/adr/`.
- `frontend/mobile/`: the Expo app. Its newest work lands on the
  `integration/release-next` branch, not `main`.

The repository has no npm workspaces: run npm inside each package's folder.

## Run the web wallet on testnet

```bash
cd frontend/wallet
npm install
npm run setup:testnet   # makes and funds two testnet fee-payer accounts, writes .env.local
npm run dev             # http://localhost:3000, on testnet
```

It is ready when http://localhost:3000/api/v2/relay answers with an account
address. The variables and each page's needs are in README.md, under "How to
run".

## Check your work

- Web wallet: `npm run typecheck` and `npm test` in `frontend/wallet/`.
- Contracts: `cargo test` in `contracts-defi/`, `stellar contract build &&
  cargo test` in `contracts-v2/` (its tests load the built wasm), and
  `cargo test --workspace` in `contracts/`.
- The DeFi contracts' builds: `scripts/verify.sh` (the price guard on
  testnet; `scripts/verify.sh mainnet` for the one on mainnet) and
  `scripts/verify-perps.sh <testnet identity>` (every perps market) in
  `contracts-defi/` each end in "All match". They need the
  toolchain recorded in `contracts-defi/expected-hashes.json`. A change to a
  contract changes its wasm hash, so record the new hash there in the same
  change. `node --test scripts/check-sources.test.mjs` checks that the source
  check still follows the guard's rules.
- The v2 contracts on testnet: `npm run v2:e2e` in `sdk/`, with the contract
  ids listed in README.md. Its report ends in `OK`.

CI tests the web wallet, the v1 contracts and the DeFi contracts. Run the
`contracts-v2` tests yourself.

## Rules

- v2 and all hackathon work stay on testnet. `lib/v2/config.ts` has no mainnet
  entry, by design. The one exception is the price guard, which the owner
  deployed on mainnet on 19 December 2026 with their own key (recorded under
  `mainnet` in `contracts-defi/deployments.json`). The perps markets stay on
  testnet and read the testnet guards.
- Secrets stay on the server. Read `V2_RELAYER_SECRET_KEY`,
  `CCTP_RELAYER_SECRET_KEY` and `ANTHROPIC_API_KEY` through `process.env` in
  server code only, never under a `NEXT_PUBLIC_` name. They live in
  `frontend/wallet/.env.local`, which git ignores.
- Tests build the Stellar ids they need at run time. The secret scanner flags
  ids written as literals in constants named like `TOKEN`, `SECRET` or `KEY`.
- A new testnet feature gets a document in `docs/` that records its run, with
  full transaction hashes a reader can open on stellar.expert.
- Commits leave out `frontend/wallet/next-env.d.ts` and
  `frontend/wallet/public/sw.js`, which the dev server and the build rewrite,
  and `frontend/wallet/AGENTS.md`, which `npm run dev` writes (Next.js's own
  notes for agents; `agentRules: false` in `next.config.js` turns it off).

## Gotchas

- Every page carries a strict Content Security Policy, set in
  `frontend/wallet/middleware.js`. `connect-src` is a closed list, so a page
  that calls a new outside host needs it added there. Only development allows
  eval, which webpack's dev build needs; a headless run needs no `bypassCSP`.
- The v2 wallet derives its second key through the WebAuthn PRF extension. To
  drive its pages headlessly, add a Chrome virtual authenticator over the
  DevTools Protocol with `hasPrf: true`.
- When driving a page with Playwright, wait for a request the page makes after
  hydration (on `/agent-limits`, the GET to `/api/agent-limits/assistant`)
  before the first click, or the click is lost.
- If a v2 wallet fails to sign with "Uint8Array expected of length …, got
  length=31", the dev server's webpack cache is stale: stop the server, move
  `frontend/wallet/.next/dev/cache/webpack` aside, and start it again.
