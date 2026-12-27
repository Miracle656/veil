---
'invisible-wallet-sdk': patch
---

`deploy()` gives the network 90 seconds to make a wallet, by the network's own clock as Horizon tells it, so a device whose clock is slow can make one as well. When Horizon does not say what time it is, the 90 seconds are by the device's clock. `deploy()` waits as long for the answer, so once it says that the transaction is not confirmed, no ledger can take it any more.
