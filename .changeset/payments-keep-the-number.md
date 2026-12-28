---
"invisible-wallet-sdk": patch
---

Name the address that was paid when it had a number in it. For a payment to a muxed address (M…, SEP-23), Horizon gives the plain account in `to` and the address in `to_muxed`. The activity feed took `to`, so the number was lost, and two payments to two addresses on one account looked the same. `counterparty` of a sent payment is now the whole address. Nothing changes for a payment to a plain account.
