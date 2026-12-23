---
'invisible-wallet-sdk': minor
---

`WalletConfig.signerWithoutPasskey`: an application can sign for a wallet that has no passkey on this device, such as one recovered from a phrase whose key the contract lists as a signer. `signAuthEntry`, and every method built on it (`addSigner`, `registerAdditionalSigner`, `setGuardian`, `approve` and so on), asks it first. A wallet with a passkey returns null and is prompted as before.
