---
'invisible-wallet-sdk': minor
---

A signed message says who signed it by the passkey's public key. `signMessage` takes the message and the signer, and `verifyMessage` takes the public key to bind to as its last argument; messages of earlier versions still verify. New passkeys are labelled with their day and a short tag, `Veil 30 Oct 2026 (a3f1)`, unless a name is given. `assertEntryAuthorized`, `rootContractCall` and `cappedExpiration` are exported, for clients that ask for an approval of their own.
