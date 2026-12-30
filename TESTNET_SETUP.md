# Running Veil on testnet

There is nothing to deploy. Veil's contracts are on Stellar's testnet already, and the
web wallet knows their addresses.

```bash
git clone https://github.com/Miracle656/veil.git
cd veil/frontend/wallet
npm install
npm run setup:testnet   # makes and funds two testnet fee-payer accounts, writes .env.local
npm run dev             # http://localhost:3000, on testnet
```

[How to run](README.md#how-to-run), in the README, has what you need first, the settings
the testnet pages use, and the tests. What to try on each page is under
[Built for Full Orbit](README.md#built-for-full-orbit), and more settings, each explained,
are in [`.env.example`](frontend/wallet/.env.example). The contracts' addresses are under
[Testnet contracts and accounts](README.md#testnet-contracts-and-accounts).

## An app of your own

Veil's v1 factory on testnet makes wallets for any app:

```
CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA
```

In [`examples/`](examples), `nextjs` and `subscription-paywall` have it filled in
already. In any other example that makes a wallet, set it as the factory address: in its
settings file, or where its code says `factoryAddress` or `factory-address`. How an app
uses it is in the [SDK's guide](docs/SDK.md).
