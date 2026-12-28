---
'invisible-wallet-sdk': minor
---

`WalletConfig.signerWithoutPasskey`: an application can sign for a wallet that has no passkey on this device, such as one recovered from a phrase whose key the contract lists as a signer. `signAuthEntry`, and every method built on it (`addSigner`, `registerAdditionalSigner`, `setGuardian`, `approve` and so on), asks it first. A wallet with a passkey returns null and is prompted as before.

`addSigner` and `registerAdditionalSigner` ask the wallet's contract which index a new signer would get, and refuse, before anything is made or signed, when a signer is there already. The v1 contract on mainnet uses the number of signers as the index, so after a removal it could write a new key over one still in use. `registerAdditionalSigner(signer, { replaces })` swaps a new passkey for another signer, such as a lost phone's, in one `rotate_signer` call.
