# Web and app parity

Which top-level surface each client has, and whether a difference is deliberate
or a gap. Web is `frontend/wallet/app`, the app is `frontend/mobile/app`. Written
for issue [#1218](https://github.com/Miracle656/veil/issues/1218).

When you add, remove or rename a top-level route in either client, update its
row here in the same PR. A gap closes in the direction given; a deliberate
difference needs a reason in the last column.

| Surface | Web | App | Status | Direction / reason |
|---|---|---|---|---|
| Create / sign in | `page.tsx` | `index`, `(onboarding)/welcome`, `create-wallet`, `login` | Both | Same job, split differently |
| Lock | `lock` | `lock` | Both | |
| Recover | `recover` | `recover` | Both | |
| Home | `dashboard` | `(tabs)/dashboard` | Both | Basic and DeFi on both. The app’s other places are the tabs Services, Activity and Agent |
| Activity | `activity` | `(tabs)/activity` | Both | `transactions` in the app is where notifications lead: it opens Activity |
| Send | `send` | `send` | Both | |
| Payment link entry | — | `pay` | Deliberate (app) | OS deep-link and SEP-7 target; forwards to Send, no UI of its own |
| Pay link page | `pay/[address]` | — | Deliberate (web) | For somebody who pays from any wallet |
| Receive | `receive` | `receive` | Both | |
| An address for each payer | `receive/addresses` | “Who paid?” in `receive` | Both | Same surface, different place |
| USDC from another chain | `receive/other-chain` | “Other chains” on Home | Gap → app | The app brings in a transfer that was started on a computer. It cannot start one |
| Money links | `m`, `mt`, `claim/[id]` | `claim`, `claim-links` | Gap → web | Both make and open them. Only the app lists the ones that were sent. `claim/[id]` is the older kind |
| Swap | `swap` | `swap` | Both | |
| Assets and token detail | `assets`, `assets/usdy`, `token/[code]` | `assets`, `token/[id]` | Both | The app also lists what can be bought, in `explore` |
| NFTs | `nfts` | `nfts` | Both | |
| Veil names | `names` | `names` | Both | |
| Veil-ians | `veil-ians` | `veil-ians` | Both | |
| Contacts | `contacts` | `contacts` | Both | |
| Yield | `yield`, `earn` | “Yield” on Home | Both | `(tabs)/earn` in the app leads to Yield |
| Pools | `pools` | “Pools” on Home | Both | |
| Perps | `perps` | “Perps” on Home | Both | Test network only |
| Agent limits | `agent-limits` | “Agent limits” on Home | Both | Test network only |
| DeFi overview | `defi`, `defi/[feature]` | `defi`, `defi/[feature]` | Both | In the app these are addresses only: they open the card on Home |
| Invest (anchor directory) | `invest` | — | Gap → app | After the eligibility gate [#743](https://github.com/Miracle656/veil/issues/743); see [#735](https://github.com/Miracle656/veil/issues/735), [#737](https://github.com/Miracle656/veil/issues/737) |
| Buy with naira | `buy-ngn` | `buy-ngn` | Both | |
| Cash out | `cashout` | `cash-out` | Both | Same surface, different route name |
| Airtime | `bills` | `airtime` | Both | Neither offers data, power, TV or betting. A link to one of those opens `not-here` in the app |
| Verify (one-time NIN check) | `verify` | `verify` | Both | |
| Buy and withdraw through anchors (SEP-24) | `buy`, `withdraw` | `buy`, `withdraw`: no page leads there | Gap → app | |
| Bulk payout | `bulk-payout` | `bulk-payout` | Both | In the app through the assistant |
| Multisig | `multisig` | `multisig` | Both | The app proposes, approves and carries out. The web wallet also sets one up |
| Vault | `vault` | — | Gap → app | A link to it opens `not-here` |
| Private payments | `privacy/{send,shield,unshield}` | `privacy/*`: no page leads there | Off in every build | App screens have no prover: [#1202](https://github.com/Miracle656/veil/issues/1202), [#724](https://github.com/Miracle656/veil/issues/724) |
| dApp directory | `dapps` | `dapps` | Both | |
| dApp browser | — | `dapp`, `settings/permissions` | Deliberate (app) | On web the page is already in a browser. Wallet injection: [#1053](https://github.com/Miracle656/veil/issues/1053) |
| Veil Connect | `connect` | — | Deliberate (web) | The window that another site opens to ask for a signature |
| Pay per use (x402) | `pay-per-use` | — | Gap → app | |
| Agent | `agent`, `settings/agent` | `(tabs)/agent`, agent options in `settings/profile` | Both | |
| Token allowances | `settings/allowances` | — | Gap → app | |
| Link a Discord account | `link-discord` | `link-discord` | Both | |
| Offline | `offline` | `offline` | Both | |
| Settings | `settings/*` | `settings/*` | Both | App-only pages are deliberate: `reveal-secret` (keypair wallets on phones without passkeys), `voice` (phone assistants) and `notifications`. `backup`, `recovery` and `network` are pages in the app; on web the first two are inline on the settings page and the network switch is on the lock screen |
| Dev-only screens | `v2-test` | `fonts`, `ui`, `(tabs)/prover-spike`, `privacy/benchmark`, `settings/v2-preview` | Deliberate | Type specimen, parts of the pages, measurements and the next wallet; not user surfaces |
| Not finished | — | `data`, `electricity`, `power`, `cabletv`, `betting`, `token/usdy` | Closed | Code without a page that leads to it |
| Server routes | `api/*`, `spp/circuits` | — | Deliberate (web) | Routes the web host serves, not screens |
