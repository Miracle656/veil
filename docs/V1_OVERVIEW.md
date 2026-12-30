# Veil v1: how it works

How the v1 passkey wallet, its services and its tools fit together, and how to
build them. It moved here from the README on 17 December 2026, unchanged, when
the README was rewritten to lead with the project as a whole. Everything here
existed before the Stellar Hacks: Full Orbit hackathon. The SDK and its
framework adapters are in [SDK.md](SDK.md).

## How it works

Veil combines WebAuthn (the browser passkey standard) with a Soroban custom account contract. When a user registers, a P-256 keypair is created on their device and the public key is stored in the wallet contract. To authorize a transaction, the user's device signs the Soroban authorization payload with their passkey. The contract verifies the full WebAuthn assertion on-chain — including the challenge binding and the ECDSA signature — before approving any action.

```
User device                        Stellar network
──────────────────────────────     ─────────────────────────────
1. register()
   └─ WebAuthn credential create
   └─ extract P-256 public key ──► deploy wallet contract
                                        └─ store public key

2. signAuthEntry(payload)
   └─ WebAuthn assertion
   └─ DER → raw sig conversion
   └─ return {pubkey, authData,
      clientDataJSON, sig}    ────► __check_auth()
                                        └─ verify challenge in clientDataJSON == payload
                                        └─ compute SHA256(authData || SHA256(clientDataJSON))
                                        └─ verify P-256 ECDSA signature
                                        └─ approve / reject
```

## Architecture

```mermaid
graph TD
    subgraph Browser["Browser (WebAuthn)"]
        UA["User Agent\n(Face ID / Fingerprint)"]
        SDK["invisible-wallet-sdk\n(React hook / Vue composable)"]
    end

    subgraph Wallet["Veil Wallet PWA (Next.js)"]
        UI["Dashboard / Send / Swap UI"]
        FP["Fee-Payer G… account\n(HKDF-derived from passkey)"]
    end

    subgraph Stellar["Stellar Network (Soroban)"]
        CONTRACT["Smart Wallet Contract C…\n(__check_auth: P-256 ECDSA verify)"]
        FACTORY["Factory Contract\n(deploy wallet instances)"]
        SAC["Native XLM SAC\n(token balances)"]
    end

    subgraph Services["Backend Services"]
        LENS["Lens\nPrice oracle (x402 gated)\nGET /price/:assetA/:assetB"]
        WRAITH["Wraith\nSAC event indexer\nGET /transfers/:address"]
        AGENT["Veil AI Agent\n(Claude + WebSocket)"]
        PG[("Postgres")]
    end

    UA -->|"biometric gesture"| SDK
    SDK -->|"passkey credential"| UA
    SDK -->|"WebAuthn signature Vec[5]"| CONTRACT
    UI -->|"sign envelope"| FP
    FP -->|"submit tx"| CONTRACT
    CONTRACT -->|"deploy"| FACTORY
    CONTRACT -->|"balance query"| SAC

    UI -->|"price fetch"| LENS
    UI -->|"transfer history"| WRAITH
    UI -->|"chat / approve tx"| AGENT
    AGENT -->|"get_price"| LENS
    AGENT -->|"get_balance"| SAC
    LENS --- PG
    WRAITH --- PG
```

> See [docs/adr/0001-two-account-model.md](adr/0001-two-account-model.md) for the design rationale behind the `C…` + `G…` two-account model.
> See [docs/adr/0002-webauthn-signature-verification.md](adr/0002-webauthn-signature-verification.md) for the full WebAuthn on-chain verification pipeline.

## Project structure

```
veil/
├── contracts/
│   ├── invisible_wallet/          # Soroban smart contract (Rust)
│   │   ├── src/
│   │   │   ├── lib.rs             # Contract entry points + __check_auth
│   │   │   ├── auth.rs            # WebAuthn ES256 verification logic
│   │   │   └── storage.rs         # Signer and guardian storage
│   │   └── Cargo.toml
│   └── factory/                   # Factory contract — deploys wallet instances
│       ├── src/
│       │   ├── lib.rs             # init(wasm_hash) + deploy(pubkey, rp_id, origin)
│       │   ├── storage.rs         # WasmHash/Admin (instance) + Deployed(salt) markers (persistent)
│       │   └── validation.rs      # P-256 public key validation
│       └── Cargo.toml
├── sdk/
│   ├── src/
│   │   ├── core.ts                # Framework-agnostic wallet core — register, deploy, login, signAuthEntry, sendPayment, addSigner, removeSigner, setGuardian, initiateRecovery, completeRecovery
│   │   ├── useInvisibleWallet.ts  # React hook — binds the core to useSyncExternalStore
│   │   ├── vue/                   # Vue 3 composable — binds the same core to refs (invisible-wallet-sdk/vue)
│   │   ├── angular/               # Angular DI service + provideVeil — standalone-compatible (invisible-wallet-sdk/angular)
│   │   ├── webauthn.ts            # WebAuthn provider interface + web/browser implementation
│   │   ├── webauthn.native.ts     # React Native implementation (react-native-passkeys) — Metro auto-resolves
│   │   ├── utils.ts               # Crypto utilities (DER→raw, pubkey extraction, SHA256, computeWalletAddress)
│   │   └── index.ts               # Package exports
│   └── package.json
├── packages/
│   └── agent/                     # Veil AI Agent (Node.js / TypeScript)
│       └── src/
│           ├── agent.ts           # Claude tool-use loop (get_price, get_balance, build_swap, build_payment, request_user_approval)
│           ├── handler.ts         # One request per POST — parsing, auth, the serverless route's contract
│           ├── txBuilder.ts       # Builds unsigned Stellar XDR transactions (swap, payment)
│           └── x402Client.ts      # x402 micropayment client — auto-pays Lens price endpoint calls
└── frontend/
    ├── website/                   # Next.js 14 marketing site (useveilapp.xyz)
    │   └── app/
    │       ├── page.tsx           # Homepage — Hero, HowItWorks, WhyVeil, DevQuickstart
    │       └── products/          # /products listing + /wallet /lens /wraith /agent detail pages
    ├── docs/                      # Nextra 3 documentation (docs.useveilapp.xyz)
    └── wallet/                    # Veil wallet app (Next.js 14, app.useveilapp.xyz)
        ├── app/
        │   ├── dashboard/         # Balance, all token assets with logos, activity feed + filters (All/Transfers/Swaps)
        │   ├── send/              # Send XLM or tokens — passkey-gated
        │   ├── swap/              # SDEX path payment swap — passkey-gated
        │   ├── agent/             # AI chat UI — WebSocket to Agent server
        │   ├── token/[code]/      # Individual token page: sparkline chart, balance, filtered txn history, actions
        │   ├── contacts/          # Address book
        │   ├── settings/          # App settings
        │   ├── recover/           # Guardian recovery flow
        │   └── lock/              # Inactivity lock screen — biometric re-auth
        ├── components/            # VeilLogo, TxDetailSheet, ContactPicker, QrScanner
        ├── hooks/                 # useInactivityLock
        └── lib/                   # txState.ts (mid-tx lock guard), passkeyAuth.ts (shared biometric gate)
```

## Services

| Service    | Description                                               | Deployed                           |
| ---------- | --------------------------------------------------------- | ---------------------------------- |
| **Lens**   | Price oracle — SDEX + AMM prices, x402 micropayment gated | <https://lens-ldtu.onrender.com>   |
| **Wraith** | SAC event indexer — transfer history for Soroban wallets  | <https://wraith-0jo1.onrender.com> |
| **Agent**  | Claude AI agent — chat, swap, payments, balance queries   | <https://veil-agent.onrender.com>  |

### Lens (unified\_price\_api)

Fastify/Prisma/Postgres oracle that ingests SDEX trades and AMM pool snapshots from Stellar. Exposes `GET /price/:assetA/:assetB` gated behind x402 micropayments (auto-paid by the agent). Deployed on Render, data stored in Supabase PostgreSQL.

### Wraith

Express/Prisma/Postgres indexer for Stellar Soroban contract events. Fills the Horizon gap for incoming SAC token transfers that classic payment endpoints miss.

Key endpoint: `GET /transfers/address/:address?direction=incoming|outgoing|both&limit=N`

Additional endpoints: `GET /summary/:address`, `GET /transfers/address/:address` with `fromDate`/`toDate`/`eventType` filters.

### Agent (packages/agent)

Claude-powered AI agent embedded in the Veil wallet. Served serverlessly from
the wallet's `/api/agent` route (one POST per message); the standalone
WebSocket server (`src/server.ts`) was retired. Requests may be bound to a
wallet-signed session: the client signs purpose-bound server-challenge bytes
with its passkey and the route resolves the wallet address from the verified
session, never from the request body. Until a mobile build performs the
challenge, session-less requests are still served under the claimed address
(set `AGENT_REQUIRE_SESSION=true` to enforce). Tools:

| Tool                    | Description                                                       |
| ----------------------- | ----------------------------------------------------------------- |
| `get_price`             | Fetches live SDEX/AMM price via Lens (x402 auto-paid)             |
| `get_wallet_balance`    | Fetches XLM + token balances via Horizon; issued assets are classified verified / unverified / unlisted by issuer |
| `get_asset_info`        | Verified issuer (and clawback/freeze properties) for USDT0 / USDC |
| `get_transfer_history`  | Fetches transfer history via Wraith + Horizon payments            |
| `build_swap`            | Builds unsigned path payment XDR (auto-adds trustline if missing) |
| `build_payment`         | Builds unsigned payment XDR                                       |
| `request_user_approval` | Sends transaction to wallet UI for passkey biometric approval     |

All transactions built by the agent are returned unsigned to the frontend, where the user approves with Face ID / fingerprint before the transaction is signed and submitted.

## Tech stack

| Layer          | Technology                                                        |
| -------------- | ----------------------------------------------------------------- |
| Smart contract | Rust, Soroban SDK (host functions `secp256r1_verify` and `sha256`) |
| Authentication | WebAuthn / FIDO2 (ES256 / P-256)                                  |
| Client SDK     | TypeScript, React hooks, @stellar/stellar-sdk v15, Web Crypto API |
| Wallet app     | Next.js 14 App Router, next-pwa                                   |
| AI Agent       | Node.js, Claude claude-sonnet-4-6, Anthropic SDK, WebSocket       |
| Price oracle   | Fastify, Prisma, Postgres (Supabase), x402 micropayments          |
| Indexer        | Express, Prisma, Postgres (Render managed), stellar-sdk v15       |
| Blockchain     | Stellar (Soroban smart contracts, testnet)                        |

## Getting started

### Prerequisites

- [Rust](https://rustup.rs/) with the `wasm32-unknown-unknown` target
- [Stellar CLI](https://developers.stellar.org/docs/tools/stellar-cli)
- Node.js 18+

### Build the contract

```bash
cd contracts/invisible_wallet
cargo build --target wasm32-unknown-unknown --release
```

### Run contract tests

```bash
cd contracts/invisible_wallet
cargo test
```

### Run the agent locally

```bash
cd packages/agent
cp .env.example .env  # fill in AGENT_KEYPAIR_SECRET, ANTHROPIC_API_KEY, ORACLE_URL, WRAITH_URL
npm install
npm run build
npm start
```

The agent exposes:

- `GET /health` — health check
- `WS /` — WebSocket chat endpoint (expects `{ type: 'chat', walletAddress, feePayerAddress, message }`)

## Roadmap

- [x] Phase 1 — Contract compiles, error types, ECDSA verification, unit tests
- [x] Phase 2 — Full WebAuthn pipeline (DER→raw, real pubkey extraction, challenge binding)
- [x] Phase 3 — Factory contract + deterministic wallet deployment
- [x] Phase 4 — RP ID / origin verification, testnet integration (smoke test)
- [x] Phase 5 — Guardian recovery, multi-signer, nonce/replay protection
- [x] Wallet app — Dashboard, send, swap, contacts, lock screen, PWA, onboarding tutorial
- [x] Token pages — Individual asset pages with sparkline chart, filtered txn history, actions
- [x] Lens oracle — Live SDEX + AMM prices, x402 micropayment gated
- [x] Wraith indexer — Soroban SAC transfer history (combined endpoint PR #6 merged)
- [x] Agent — Claude AI assistant: balance, prices, swaps, payments — all passkey-gated
- [x] Marketing website — Products section with individual pages for all 4 products
- [x] Mainnet — contracts deployed and source-verified; passkey-authorized payment and Soroswap swap settled on-chain

## Security

See the [Security docs](https://docs.useveilapp.xyz/security) and the [Threat Model](https://docs.useveilapp.xyz/threat-model) for the full STRIDE analysis, trust assumptions, and residual risks.

### Verifying contract builds

The Soroban contracts build reproducibly, so you can confirm a deployed contract
hash was produced from this source. With Docker installed, run
`scripts/reproducible-build.sh` to rebuild and compare against the committed
`contracts/expected-hashes.json`. See [docs/reproducible-build.md](reproducible-build.md).
