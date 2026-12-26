---
'invisible-wallet-sdk': minor
---

A signed message says who signed it by the passkey's public key. `signMessage` takes the message and the signer, and `verifyMessage` takes the public key to bind to as its last argument; messages of earlier versions still verify. New passkeys are labelled with their day and a short tag, `Veil 30 Oct 2026 (a3f1)`, unless a name is given, and each has a random `user.id` of its own. The new option `otherWallets` names where the other wallets of a device are kept: `register()` tells the authenticator which passkeys open those too. `rotateSigner` tries the signed call before it submits it, as adding and removing a signer do. `assertEntryAuthorized`, `rootContractCall` and `cappedExpiration` are exported, for clients that ask for an approval of their own.
