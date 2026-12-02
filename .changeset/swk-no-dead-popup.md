---
'invisible-wallet-sdk': patch
---

Stop the Stellar Wallets Kit adapter (`invisible-wallet-sdk/stellar-wallets-kit`) opening a popup at an address that was never deployed. On an ordinary website, with no `url` configured, `isAvailable()` is now `false` and every call rejects with `ext: 'not_available'` and a pointer to Veil Connect, instead of failing on a blank page. Inside the Veil app's dApp browser (`window.veil`) nothing changes. A page that implements the popup protocol can still be named with `url`; only Veil's own origin or localhost is opened.
