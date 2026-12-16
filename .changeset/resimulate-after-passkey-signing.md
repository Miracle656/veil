---
'invisible-wallet-sdk': patch
---

Simulate passkey-gated calls a second time after signing (#1567). `sendPayment`, `setGuardian`, `rotateSigner` and `approve` assembled their transaction from a recording-mode simulation made before the passkey signed, so its resources left out what the wallet's `__check_auth` reads and spends to verify the WebAuthn signature, and the transaction failed on chain with `ResourceLimitExceeded` after the fee was charged. They now sign, simulate the signed transaction, and assemble from that simulation, the order `addSigner` and `removeSigner` already follow. SEP-43 `signTransaction` returns XDR assembled the same way. A call with no address credential to sign makes no extra RPC request.
