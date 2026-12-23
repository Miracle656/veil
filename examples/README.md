# Examples

This directory contains example implementations of the Invisible Wallet SDK.

## All examples

Every folder in this directory, with a link, what it shows and what you need to run it. Each folder has its own README with the steps, except `vanilla`, `elements` and `veil-connect`, which are a single `index.html`.

Rows marked **Demonstration only** carry a warning in their README: they show an idea and are not safe to use as they are. Read the warning before you copy from them.

### Web frameworks and plain HTML

| Example | What it shows | Needs |
|---|---|---|
| [angular](angular/) | A standalone Angular 18 starter for the `invisible-wallet-sdk/angular` adapter. | Browser |
| [astro](astro/) | A static Astro landing page with the passkey wallet running as a React island. | Browser |
| [elements](elements/) | The drop-in `<veil-button>` web component on a plain HTML page. | Browser |
| [nextjs](nextjs/) | A Next.js 14 App Router starter: passkey registration, wallet deployment, balance and a send form, on testnet. | Browser |
| [nuxt](nuxt/) | A Nuxt 3 starter: registration, deployment, balance, and a server route for the SEP-24 interactive callback. | Browser |
| [remix](remix/) | A Remix (Vite) starter: registration, a `loader` that reads the balance and an `action` that submits the payment, both on the server. | Browser |
| [solid](solid/) | A Vite + Solid.js app on `invisible-wallet-sdk/solid`: register, login and send. | Browser |
| [sveltekit](sveltekit/) | A SvelteKit starter on the `/svelte` subpath: registration, deployment, balance and a payment. | Browser |
| [vanilla](vanilla/) | One HTML page that uses the SDK with no framework: register, deploy, login and sign. | Browser |
| [veil-connect](veil-connect/) | One HTML page that stands in for another app and connects to a Veil wallet running on your machine. | Browser, and the wallet running locally |
| [vite-react](vite-react/) | A Vite + React + TypeScript starter: register, dashboard and send. | Browser |
| [vue](vue/) | A Vite + Vue 3 starter on `invisible-wallet-sdk/vue`: register, login and send. | Browser |

### Mobile and desktop

| Example | What it shows | Needs |
|---|---|---|
| [capacitor](capacitor/) | A Capacitor 6 mobile wallet with biometric passkey flows on iOS and Android. **Demonstration only.** | Phone (iOS or Android), or a browser for development |
| [electron](electron/) | An Electron desktop wallet that runs the web SDK unchanged in the renderer. **Demonstration only.** | Desktop (Electron) |
| [expo](expo/) | A minimal Expo app that uses the SDK on React Native. | Phone: a real device, passkeys do not work on simulators |
| [tauri](tauri/) | A Tauri desktop wallet that registers and signs through Tauri's biometric plugin instead of browser WebAuthn. **Demonstration only.** | Desktop (Tauri, with Rust) |

### Browser extensions

| Example | What it shows | Needs |
|---|---|---|
| [chrome-extension](chrome-extension/) | A Manifest V3 extension with a side panel for the wallet and message passing between panel, background and page. It simulates the wallet actions. | Chrome extension |
| [dapp-connector](dapp-connector/) | A reference for how a dApp talks to the Veil wallet through SEP-43 (`window.stellar.veil`). | Chrome extension |

### Payments and bots

| Example | What it shows | Needs |
|---|---|---|
| [agent-tip-bot](agent-tip-bot/) | An autonomous agent that scores creator posts and tips the best ones with XLM on testnet. | Node.js script, with an Anthropic API key |
| [discord-faucet](discord-faucet/) | A `discord.js` bot with a `/faucet` command that sends 10 testnet XLM to a Stellar account. **Demonstration only.** | Node.js script, with a Discord bot |
| [payroll](payroll/) | A script, made to run from cron, that pays several people in one Stellar transaction. | Node.js script |
| [qr-pos](qr-pos/) | A shop screen: enter an amount, show a SEP-7 `pay` QR code and watch for the payment. **Demonstration only.** | Browser (tablet-friendly) |
| [subscription-paywall](subscription-paywall/) | A Next.js paywall where a recurring payment authorization on chain unlocks premium pages. **Demonstration only.** | Browser |
| [x402-api](x402-api/) | An Express server that charges 0.01 XLM per request with x402, and a Next.js client that pays with the Veil passkey, on testnet. | Browser, and a Node.js server |

## Vue 3

The `vue/` directory contains a Vite + Vue 3 starter built on
`invisible-wallet-sdk/vue`, covering register, login and send. See
[vue/README.md](vue/README.md).

For the SSR flavour, `nuxt/` runs the same composable inside Nuxt 3.

## Vanilla JavaScript

The `vanilla/` directory contains a complete HTML page demonstrating how to use the SDK without any framework dependencies.

### Running the vanilla example

1. Build the SDK:
   ```bash
   cd sdk
   npm run build
   ```

2. Serve the HTML file:
   ```bash
   cd examples/vanilla
   python -m http.server 8000
   # or use any static file server
   ```

3. Open http://localhost:8000 in your browser

### Features demonstrated

- Register a new passkey credential
- Deploy a wallet contract on Stellar testnet
- Login with existing credentials
- Sign test payloads with biometric authentication

### Requirements

- Modern browser with WebAuthn support (Chrome, Firefox, Safari, Edge)
- HTTPS or localhost (required for WebAuthn)
- A Stellar testnet account with XLM for transaction fees

## Discord Faucet

The `discord-faucet/` directory contains a `discord.js` bot that registers a
`/faucet` slash command and sends 10 testnet XLM to a requester-provided Stellar
account with per-user rate limiting.

## AI Tipping Agent

The `agent-tip-bot/` directory contains an autonomous Claude-powered agent that scores creator posts and tips the best ones with XLM on Stellar testnet.

See [agent-tip-bot/README.md](agent-tip-bot/README.md) for setup and usage.
