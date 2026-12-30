# The hackathon's pages, used by a program

```bash
cd frontend/wallet
npm install
npm run demo
```

This opens Veil's live site in Chrome with a software passkey, makes a new test wallet on each page, and
follows the README's "Try it" steps with test money:

| Page | What it does |
|---|---|
| `/perps` | Opens a 5x long position at the price guard's price, and closes it |
| `/yield` | Puts test USDC into a vault, moves it to Blend v2.1, takes it out |
| `/agent-limits` | Gives an agent a key, a daily limit and one shop. It buys there over x402, a second shop is refused, and the assistant buys lunch |
| `/receive/addresses` | Makes an address for a customer, pays it from the page behind its link, and waits for "Paid" |
| `/v2-test` | Makes a v2 wallet with a passkey, and pays from it. No fee is taken from the wallet |
| `/pay-per-use` | Asks a web address for its price, pays it over x402, and gets the answer |

It then looks every transaction up on Stellar, reads the price guard on mainnet, and prints the links. It takes
about two minutes, needs no key and no money, and ends with exit code 0 only when all of it worked.

On your own copy it visits one page after the other, which takes about six minutes.

```bash
npm run demo -- http://localhost:3000     # your own copy, started with npm run dev in another terminal
npm run demo -- --only perps,agent        # some of the pages
npm run demo -- --watch                   # with the windows open
```

A page that stops leaves a picture of itself in `results/`. GitHub runs it every morning:
[Live demo](https://github.com/Miracle656/veil/actions/workflows/live-demo.yml).

**What it does not show.** The passkey is Chrome's own test authenticator, not a phone's or a laptop's. Deposits
from another chain need a browser wallet with test USDC, and are not in it. Nor is the Android app. On Pay per use it
pays in USDC; paying in EURC needs test EURC from Circle's faucet.
