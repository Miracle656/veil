---
"invisible-wallet-sdk": minor
---

Add experimental stealth payments as CAP-23 claimable balances behind the
`invisible-wallet-sdk/stealth-payment` subpath export, plus
`claimableBalanceReserveXlm`, deterministic balance IDs, transaction hashes
and charged fees on claimable-balance results. The sender carries the
two-claimant reserve while a balance is unclaimed and can reclaim only at or
after the deadline; a receiver claim consumes the balance.
