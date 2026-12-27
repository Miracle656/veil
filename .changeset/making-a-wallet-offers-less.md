---
'invisible-wallet-sdk': patch
---

Making a wallet on mainnet offers 0.01 XLM for its place in a ledger, as every other call does. The account that pays has to have all of an offer free, though the ledger takes only what the others in it pay. When the factory says that the wallet is made already, its error number 3, `deploy()` returns it with `alreadyDeployed: true`. The error of a transaction that the network refuses names the reason, such as `txInsufficientBalance`. `spendableNativeXlm` and `calculateAccountReserve` are exact to the last unit, and count the entries that an account keeps for others (`num_sponsoring`) and those that others keep for it (`num_sponsored`).
