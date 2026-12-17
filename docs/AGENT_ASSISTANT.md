# Veil's assistant buys under the agent's key

On `/agent-limits`, on Stellar testnet, you can ask Veil's assistant for
something in words, such as "Get me lunch and something to read". The
assistant runs on Claude and decides which shops to buy from. The page pays
each shop's paid API over x402 with the agent's key. The wallet's own policies
still decide every payment: the daily spending limit and the list of shops
(ADR 0009). Veil's x402 facilitator settles what the wallet allows
(docs/X402_FACILITATOR.md).

Built on 17 December 2026, during the hackathon. It builds on two pieces made
earlier the same day: the screen that gives the agent its key, limit and list
(#1610), and the shops' paid API with Veil's x402 facilitator (#1612).

## How it works

1. The page posts the question to `POST /api/agent-limits/assistant`.
2. The server asks Claude, with one tool, `buy_from_shop`. The tool never runs
   on the server: the agent's key lives in the page, and the server never sees
   it. When Claude asks to buy, the server returns the calls to the page with
   the conversation so far, sealed.
3. The page buys each item in turn with the agent's key (`agentBuys`, the same
   x402 purchase as the screen's own buttons). Each purchase appears in "What
   happened" with its transaction.
4. The page posts the sealed conversation back with what happened. The server
   gives Claude the results and asks again, until Claude answers in words.

Claude is not told the limit or the list. It tries what you ask for and the
wallet decides, so a refusal shown on the page came from the chain, not from
the model being careful.

## What the server checks

| Check | Why |
|---|---|
| The conversation is sealed with an HMAC keyed from the server's Anthropic key, and expires after 15 minutes | The page can add results only where Claude asked for them. It cannot rewrite what Claude said, or the thinking blocks, which go back exactly as they came. |
| What a result tells Claude is built on the server from checked fields: an item of at most 200 characters, a 64-character hash, one of four refusal codes, or an error of at most 160 characters | Words sent by the page never reach Claude as the wallet's reason. A refusal's reason is the server's own text for its code. |
| A question is 1 to 300 characters, and starts a new conversation | No history to pile up. |
| At most 4 purchases and 6 calls to the model for one question | A confused conversation cannot loop or overspend. Calls past the cap, and calls to a shop that does not exist, are answered by the server without asking the page. |
| 60 calls an hour per caller, and 1,000 a day per server instance | The facilitator's limit per caller, plus a daily ceiling on what the assistant can cost. |
| A browser request must come from the site itself | Another site cannot spend the assistant on its visitors' behalf. |

The model's failures reach the page in plain words: busy (429), not set up
(503) or could not answer (502). The detail goes to the server log.

## The request to the model

`claude-opus-5-5`, with adaptive thinking at medium effort, `max_tokens`
16,000 and no streaming, since answers are short. The tool is strict, and its
only field is the shop, one of Cafe, Bookshop or Market. Tool use is not forced:
this model refuses that. A request that a safety classifier declines is re-run
on a fallback model chosen by the API (`fallbacks: "default"`, beta
`server-side-fallback-2026-07-01`). A turn cut off by `max_tokens` is never
run.

The prompt is in `SYSTEM` in `frontend/wallet/lib/agentAssistant.ts`.

## Setting it up

The server needs `ANTHROPIC_API_KEY`. `GET /api/agent-limits/assistant` says
whether it is set (`{ "ready": true, "model": "claude-opus-5-5" }`), and the
page says so when it is not. Veil's other assistant, at `/api/agent`, keeps
its own provider settings; this route uses Claude only.

## Through the screen on testnet (2026-12-17)

A run of `/agent-limits` on localhost with a test passkey. Wallet
`CB3O4OOTO2XFK4DGMA7OYHZ24AXCTZKNDRASN4SYYZT5FGPUMTCY2VAU`; the agent's key may
send 3 XLM a day, to the Cafe and the Bookshop only. Veil's fee payer
`GAFKJMDQ…QKGV` paid every fee. Horizon shows each purchase as one transfer of
1 XLM from the wallet to the shop.

| Step | Result |
|---|---|
| Create the test wallet | `bdf80a4a4f6de913ad30a529291cb3449d94d98e0ebf7bb31aeaaf8e2e310956`, 0.0693 XLM |
| Give the agent a key: 3 XLM a day, Cafe and Bookshop | `ec830bd557cd35c164655ac8a762f0c33df1f6d015b826309fe5c2a64043e99a`, 0.2843 XLM |
| Ask: "Get me lunch and something to read." | Claude bought from both. Cafe: `bf727d5b8159057c3d82c173bf60048143540806783d47f271596401b6566f6b`, 0.2331 XLM. Bookshop: `0382f6499c8441262d998f8415c485a2207f1fb38a7886f02fbfb66ef612cb46`, 0.0189 XLM. |
| Ask: "Buy me some fruit from the Market." | Claude tried; the wallet refused, as the Market is not on the list. Nothing was sent. |
| Ask: "Get me two more lunches from the Cafe." | The first, the third XLM of the day: `3eb3374c0d7f3198548ffa2461f169bee1f4be0806acbc577148eed607826fde`, 0.0189 XLM. The wallet refused the second: over the limit. |

Claude's answers named what it bought, what each item was, and which purchase
the wallet refused and why. A question took 7 to 29 seconds, longer when more
purchases settled.

## Not built

- **Mainnet.** The shops, the facilitator and the fee payer are testnet only.
- **Veil's main assistant using such a key.** The chat at `/agent` does not
  hold one; only this page does.
- **Memory across questions.** Each question starts again.
- **The screen in the mobile app.**
