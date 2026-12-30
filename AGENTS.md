# AGENTS.md

Veil is a passkey smart wallet on Stellar. The v1 wallet is live on mainnet.
The v2 wallet (an OpenZeppelin smart account that needs a passkey and an
ML-DSA-65 key) and all of the Stellar Hacks: Full Orbit work run on testnet,
with the exceptions under "Rules".
README.md is the source of truth for what was built, its proof on chain, and
what existed before 14 December 2026: read its "Built for Full Orbit" section
before you assess or change any of that work.

## Check it without a key

`node scripts/check-full-orbit.mjs`, from the repository root, needs Node.js 20.9 or later and
nothing else. It looks up every transaction the README names for Full Orbit, compares the bytecode of
each contract with the hash recorded here, and asks the price guard on mainnet for its prices.
`node scripts/mainnet-use.mjs` counts Veil's use with real money. Both only read.

`npm run demo` in `frontend/wallet`, after `npm install` there, uses the live site as a visitor
does: Chrome with a software passkey makes new test wallets, goes through perps, yield, agent
limits, deposit addresses, the v2 wallet and pay per use, and looks every transaction up on Stellar.
It takes about two minutes and ends with exit code 0 when all of it worked. `npm run demo -- http://localhost:3000` does the same on your
own copy.

## Where things are

- `frontend/wallet/`: the web wallet (Next.js). The testnet pages are
  `app/agent-limits`, `app/v2-test`, `app/pay-per-use` and
  `app/receive/other-chain`, with their routes under `app/api/`.
  `app/receive/other-chain` runs on mainnet too, while the server has its
  mainnet delivery key and that account holds at least 5 XLM. It takes USDC
  from the chains `CCTP_MAINNET_CHAINS` names, Base alone when it is not set
  (`docs/CCTP_DEPOSIT.md`).
  `app/yield` is built for both networks and closed to the public on mainnet
  for now (`docs/YIELD_ROUTER.md`). `app/earn` follows it there.
  `app/receive/addresses` (deposit addresses, W… on the wallet's contract and M… on its
  spending account) and the public pay page they link to, `app/pay/[address]`, are open
  to everybody, with test money and with real money, on mainnet with M… alone:
  `lib/depositsOpen.ts` decides (`docs/DEPOSIT_ADDRESSES.md`). What differs by
  network is in `lib/depositNetworks.ts` alone. Which kind a new address is, is decided in
  `lib/depositKind.ts` alone: never make a W address for a wallet that this website cannot
  move money out of, and never change the kind of one on a list. Never give a W address, or a
  transaction that holds one, to the Stellar SDK: version 14 throws on it. Use
  `@veil/muxed-contract` and plain RPC questions (`lib/rpcAsk.ts`). Paying one, from
  Send or from the pay page, is `lib/muxedPayment.ts`. It signs for the one network it is
  handed, and reads the finished bytes again before it does: keep that check.
  M is one classic payment (`lib/spendingPayment.ts`), with the same check, and what came in
  is read from Horizon (`lib/accountDeposits.ts`).
  `lib/depositsPaid.ts` keeps one from being paid twice while it is not confirmed.
- `frontend/wallet/app/m` (real money) and `app/mt` (test money): the page of a money link,
  for somebody who may have no wallet. A link is `/m#<code>`, and `/m#<code>.<note>` with a
  note. The code is 25 letters and digits: 16 secret bytes, and 2 that show whether it was cut,
  changed or belongs to the other network. `lib/linkCode.ts` makes and reads it, and says how
  the key of the link's own account is made of it. That form is fixed: links that are out
  there must open. `lib/moneyLink.ts` makes the transactions. The app copies both, so they ask
  nothing and keep nothing, and `linkCode.ts` imports nothing. `lib/claimMoney.ts` reads and
  takes, `lib/claimLink.ts` holds the link until it is used. `app/claim/[id]` is for links of
  the older kind. `components/claim/preview.ts` is what a chat shows. Never put a code, a key,
  or the address of the page into a request, a log, an error or localStorage.
- `frontend/wallet/lib/defiTour.ts`: the words of the DeFi tour, which starts
  the first time somebody switches to DeFi, and from "Show me around". Its stops
  point at `data-tour` attributes: keep them when you change those screens. A
  notice that stands in for a page, such as "Closed for now", carries
  `data-tour-instead`, so that seeing it does not count as seeing the page. The
  tour itself is in `components/tour/`. `components/defi/TryTestnet.tsx` is the
  one way to testnet from a page on mainnet, and the tour points at it.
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
- `sdk/src/testnetFees.ts` (`@veil/testnet-fees` in the web wallet): how every
  contract call gets its fee. Assemble with `assembleCall` and sign with
  `signCall`, not with the Stellar SDK's own, which fails while testnet's
  storage is dear. On mainnet both do what the Stellar SDK does.
- `docs/`: one document per feature, each recording its testnet run with full
  transaction hashes. The owner keeps the hashes of what was tried with real
  money: never write them here, nor the owner's addresses. Design records are in
  `docs/adr/`.
- `frontend/mobile/`: the Expo app. Its newest work, the public Android app, is on
  the `feat/android-app` branch, not `main`.

The repository has no npm workspaces: run npm inside each package's folder.

## Run the web wallet on testnet

Needs Node.js 22 (20.9 or later runs it too, with warnings during the install), and
Chrome or another browser with passkeys. The contract checks further down also need the
Stellar CLI (30.0.1 or later) and Rust with the target from
`rustup target add wasm32v1-none`.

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
  entry, by design. There are six exceptions. The first is the price guard,
  which the owner deployed on mainnet on 19 December 2026 with their own key
  (recorded under `mainnet` in `contracts-defi/deployments.json`). The perps
  markets stay on testnet and read the testnet guards. The second is deposits
  from other chains (`docs/CCTP_DEPOSIT.md`): on mainnet a separate server-only
  key, `CCTP_MAINNET_RELAYER_SECRET_KEY`, pays for the deliveries, and for
  setting a new wallet up before any money goes to it. Testnet stays
  the default: `app/api/cctp/deliver` and the calls in `lib/cctpDeposit.ts`
  use mainnet only when asked (`?network=mainnet`, `network: 'mainnet'`).
  They were tried with real money on 22 December 2026: 1 USDC from Base reached a
  Veil wallet in 12 seconds, and a second one a spending account in 14. Still to
  try: the Standard speed, a deposit to a brand-new wallet, and every other chain.
  The third is Yield, and Earn with it (`docs/YIELD_ROUTER.md`): on mainnet it
  lends 1 to 100 USDC a deposit from the spending account into Blend's Fixed
  v2.1 pool. It is closed to the public for now, and was tried with real money
  on 22 December 2026, 1 USDC in and out again. `MAINNET_OPEN_TO_ALL` in
  `lib/yield/openToAll.ts` is the one line that opens and closes putting in and
  moving. The owner decides it. Taking money out is always open: never make it
  depend on that line, or on the limits.
  The fourth is deposit addresses (`docs/DEPOSIT_ADDRESSES.md`), open on mainnet
  since 26 December 2026 with M… alone, as above. The fifth is money links: `app/m`
  opens the ones with real money. The Android app makes them, never the website.
  The sixth is Pools and Swap (`app/pools`, `app/swap`), which work with real money too.
  `scripts/setup-testnet.mjs` stays testnet only.
- Secrets stay on the server. Read `V2_RELAYER_SECRET_KEY`,
  `CCTP_RELAYER_SECRET_KEY`, `CCTP_MAINNET_RELAYER_SECRET_KEY` and
  `ANTHROPIC_API_KEY` through `process.env` in server code only, never under a
  `NEXT_PUBLIC_` name, and never log or return them. They live in
  `frontend/wallet/.env.local`, which git ignores, except the mainnet key,
  which the owner keeps in Vercel's Production settings.
- On mainnet no USDC goes to a wallet that `checkRecipient` (`lib/cctp.ts`) has
  not found on the ledger with Veil's own settings. Keep that check before the
  burn, in the page and in `sendDeposit`, and before the delivery. Before the
  burn only a wallet made for the web passes; one made in the Android app is
  still paid what was already burned to it. A passkey's public key goes to the
  route in the body, never in the address.
- On mainnet USDC goes to a spending account (G…) only when `checkRecipient` has
  read that it can be paid Circle's USDC now, for a request that names its Veil
  wallet and that wallet's passkey, before the burn and before the delivery. The
  page aims at one only by `keepableSpendingAccount` (`lib/feePayer.ts`): its key
  is here and can be had again. Muxed addresses are refused.
- Mainnet deposits work only at https://app.useveilapp.xyz (`bringsToMainnet` in
  `lib/cctp.ts`), in the page and in the route. A localhost page is let through
  outside production, to look at it and not to send from it.
- Setting a wallet up links it to this website. The page says so, and the person
  agrees, before it asks for that.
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
