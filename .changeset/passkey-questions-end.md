---
'invisible-wallet-sdk': patch
---

On React Native, a question for a passkey always ends. Android closes the passkey sheet without an answer when somebody presses Home and comes back by the app's icon. When the app was away while the question was open, and is in front again for five seconds without an answer, creating a passkey and signing with one reject with "The question about your passkey got no answer. Try again." An answer that comes later changes nothing. A sheet that is open, or opens late, is waited for.
