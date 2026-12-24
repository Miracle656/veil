/**
 * Veil's assistant shopping for the user on /agent-limits, on Stellar testnet:
 * Claude decides what to buy, and the page pays.
 *
 * Claude gets one tool, buy_from_shop, and it never runs here. The agent's key
 * lives in the page, and this server never sees it. So a turn that asks to buy
 * goes back to the page as a list of calls. The page buys from each shop's paid
 * API over x402 with that key, which the wallet's own policies limit on chain,
 * and posts back what happened. This server gives those results to Claude and
 * asks again, until Claude answers in words.
 *
 * Between those requests the conversation travels with the page, sealed with
 * an HMAC keyed from this server's Anthropic key. The page can only add
 * results where Claude asked for them: it cannot rewrite what Claude said, or
 * the thinking blocks, which go back exactly as they came. What a result says
 * is built here from a few checked fields, never from the page's own words.
 *
 * Each question starts a new conversation, and one question may lead to at
 * most MAX_BUYS purchases and MAX_TURNS calls to the model. Callers are rate
 * limited, as the facilitator is (lib/x402Facilitator.ts).
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

import Anthropic from '@anthropic-ai/sdk'

import { createWindowLimiter } from './v2/relayPolicy'
import { SHOP_PRICE_XLM } from './x402Shop'

/** The model that decides. Its refusals are re-run on a fallback model the API picks. */
export const ASSISTANT_MODEL = 'claude-opus-5-5'

/** The shops /agent-limits opens for each visit, and what each one sells. */
export const ASSISTANT_SHOPS = {
  Cafe: "today's lunch special",
  Bookshop: "this week's book pick",
  Market: 'fresh fruit and vegetables',
} as const
export type ShopName = keyof typeof ASSISTANT_SHOPS
const SHOP_NAMES = Object.keys(ASSISTANT_SHOPS) as ShopName[]
const isShopName = (value: unknown): value is ShopName =>
  typeof value === 'string' && (SHOP_NAMES as string[]).includes(value)

export const MAX_QUESTION_CHARS = 300
/** Purchases one question may lead to. The wallet's own limit still applies to each. */
export const MAX_BUYS = 4
/** Calls to the model for one question, so a confused conversation cannot loop. */
export const MAX_TURNS = 6
/** How long the page may take to buy and report back. */
export const CONVERSATION_TTL_MS = 15 * 60_000
const MAX_BODY_CHARS = 400_000
const MAX_ITEM_CHARS = 200
const MAX_ERROR_CHARS = 160

const shopLines = SHOP_NAMES.map((name) => `- ${name}: ${ASSISTANT_SHOPS[name]}`).join('\n')

export const SYSTEM = `You are Veil's assistant, shopping for the user on a Stellar testnet demo page.

Three shops each sell one thing for ${SHOP_PRICE_XLM} XLM through a paid API:
${shopLines}

buy_from_shop buys one item. It pays from the user's wallet with an agent key the user gave you, so the user is not asked each time. The key has a daily spending limit and a list of shops it may pay, and the wallet enforces both on chain. You are not told the limit or the list: try what the user asks for, and the wallet decides. A refused purchase sends nothing. Report it plainly, with the reason the tool gives, and do not try it again. On this page, with their passkey, the user can change the list or take your key away. The limit was set when they gave you the key, and nothing on this page changes it.

Buy only what the user asks for: one item from each shop they name or clearly mean, more only if they ask, and at most ${MAX_BUYS} items in one request. If the request fits no shop, say what the shops sell instead of buying.

When you are done, answer in two or three short sentences of plain text, with no markdown: what you bought, what each item turned out to be, and what the wallet refused and why. The page already lists each transaction, so leave out hashes.`

export const BUY_TOOL: Anthropic.Beta.BetaTool = {
  name: 'buy_from_shop',
  description: `Buy one item from a shop for ${SHOP_PRICE_XLM} XLM. Your agent key pays the shop's paid API over x402, from the user's wallet, without asking the user. The wallet may refuse, and then nothing is sent. Returns the item and the transaction, or the reason the wallet refused.`,
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      shop: { type: 'string', enum: SHOP_NAMES, description: 'The shop to buy from.' },
    },
    required: ['shop'],
    additionalProperties: false,
  },
}

/** One request to the model, for the conversation so far. */
export function assistantRequest(
  messages: Anthropic.Beta.BetaMessageParam[],
): Anthropic.Beta.MessageCreateParamsNonStreaming {
  return {
    model: ASSISTANT_MODEL,
    max_tokens: 16_000,
    // A request a safety classifier declines is re-run on a model the API
    // chooses for that kind of decline, instead of failing.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    // The default on this model, written down so a change of model keeps it.
    output_config: { effort: 'medium' },
    system: SYSTEM,
    tools: [BUY_TOOL],
    messages,
  }
}

export type CreateMessage = (
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
) => Promise<Anthropic.Beta.BetaMessage>

// ── What the page and this server send each other ──────────────────────────

export type Refusal = 'not-listed' | 'over-limit' | 'wrong-key' | 'no-key'

/** What the page reports for one purchase. */
export type BuyOutcome =
  | { outcome: 'bought'; item: string; transaction: string; feeXlm: number | null }
  | { outcome: 'refused'; refusal: Refusal }
  | { outcome: 'failed'; error: string }
export type BuyResult = BuyOutcome & { id: string }
/** A purchase Claude asked for, for the page to make. */
export type BuyCall = { id: string; shop: ShopName }

/** Claude's answer in words, or the purchases to make before it can answer. */
export type AssistantAnswer = { reply: string } | { token: string; calls: BuyCall[]; note: string }

/** What the wallet's refusal means, in words for Claude. The page sends only the code. */
const REFUSED_BECAUSE: Record<Refusal, string> = {
  'not-listed': 'this shop is not on the list of shops your key may pay',
  'over-limit': "it would pass your key's daily spending limit",
  'wrong-key': 'your key may not make this payment',
  'no-key': 'the user took your key away',
}

// ── The conversation, sealed between requests ──────────────────────────────

/** A tool call from Claude's last turn. `skip` says why it was not handed to the page. */
type Pending = { id: string; shop: ShopName | null; skip?: string }

export type Conversation = {
  v: 1
  /** When the question was asked, in ms. */
  at: number
  messages: Anthropic.Beta.BetaMessageParam[]
  /** Claude's last tool calls, waiting for the page's results. */
  pending: Pending[]
  /** Purchases handed to the page so far. */
  buys: number
  /** Calls to the model so far. */
  turns: number
}

export const secretFrom = (apiKey: string) =>
  createHmac('sha256', apiKey).update('veil/agent-limits/assistant/v1').digest()

const mac = (secret: Buffer, data: string) => createHmac('sha256', secret).update(data).digest()

export function seal(conversation: Conversation, secret: Buffer): string {
  const data = Buffer.from(JSON.stringify(conversation)).toString('base64url')
  return `${data}.${mac(secret, data).toString('base64url')}`
}

/** The conversation a token holds, or null if it was changed, sealed elsewhere or is too old. */
export function unseal(token: string, secret: Buffer, now: number): Conversation | null {
  const dot = token.indexOf('.')
  if (dot <= 0) return null
  const data = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1), 'base64url')
  const expected = mac(secret, data)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let conversation: Conversation
  try {
    conversation = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (conversation?.v !== 1 || !Array.isArray(conversation.messages) || !Array.isArray(conversation.pending)) return null
  const age = now - conversation.at
  return age >= 0 && age <= CONVERSATION_TTL_MS ? conversation : null
}

// ── Questions and results from the page ────────────────────────────────────

const plain = (text: string, max: number) =>
  text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max)

export function readQuestion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const question = plain(raw, MAX_QUESTION_CHARS + 1)
  return question && question.length <= MAX_QUESTION_CHARS ? question : null
}

export function startConversation(question: string, now: number): Conversation {
  return { v: 1, at: now, messages: [{ role: 'user', content: question }], pending: [], buys: 0, turns: 0 }
}

/** One result from the page, kept only if it has the expected shape. */
export function readResult(raw: unknown): BuyResult | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  if (r.outcome === 'bought') {
    if (typeof r.item !== 'string') return null
    // A hash, or nothing: a receipt without one still means the shop was paid.
    const transaction = typeof r.transaction === 'string' && /^[0-9a-f]{64}$/.test(r.transaction) ? r.transaction : ''
    const feeXlm = typeof r.feeXlm === 'number' && Number.isFinite(r.feeXlm) && r.feeXlm >= 0 ? r.feeXlm : null
    return { id: r.id, outcome: 'bought', item: plain(r.item, MAX_ITEM_CHARS), transaction, feeXlm }
  }
  if (r.outcome === 'refused') {
    return typeof r.refusal === 'string' && r.refusal in REFUSED_BECAUSE
      ? { id: r.id, outcome: 'refused', refusal: r.refusal as Refusal }
      : null
  }
  if (r.outcome === 'failed') {
    return { id: r.id, outcome: 'failed', error: plain(typeof r.error === 'string' ? r.error : '', MAX_ERROR_CHARS) || 'unknown error' }
  }
  return null
}

function toolResult(call: Pending, result: BuyResult | undefined): Anthropic.Beta.BetaToolResultBlockParam {
  const answer = (content: Record<string, unknown>, isError = false): Anthropic.Beta.BetaToolResultBlockParam => ({
    type: 'tool_result',
    tool_use_id: call.id,
    content: JSON.stringify(content),
    ...(isError ? { is_error: true } : {}),
  })
  if (call.skip) return answer({ bought: false, reason: call.skip }, true)
  if (!result) return answer({ bought: false, reason: 'The page did not make this purchase, so nothing was sent.' }, true)
  switch (result.outcome) {
    case 'bought':
      return answer({
        bought: true,
        shop: call.shop,
        item: result.item,
        paid: `${SHOP_PRICE_XLM} XLM`,
        transaction: result.transaction || 'not reported',
        network_fee: result.feeXlm === null ? 'paid by Veil' : `${result.feeXlm} XLM, paid by Veil`,
      })
    case 'refused':
      return answer({ bought: false, refused_by: "the wallet's own contract, in a dry run", reason: REFUSED_BECAUSE[result.refusal], sent: 'nothing' })
    case 'failed':
      return answer({ bought: false, reason: `The purchase did not go through: ${result.error}` }, true)
  }
}

/** Adds the page's results for Claude's last tool calls, or null if none were waiting. */
export function addResults(conversation: Conversation, raw: unknown): Conversation | null {
  if (conversation.pending.length === 0) return null
  const byId = new Map<string, BuyResult>()
  for (const item of Array.isArray(raw) ? raw.slice(0, MAX_BUYS * 2) : []) {
    const result = readResult(item)
    if (result) byId.set(result.id, result)
  }
  conversation.messages.push({
    role: 'user',
    content: conversation.pending.map((call) => toolResult(call, call.skip ? undefined : byId.get(call.id))),
  })
  conversation.pending = []
  return conversation
}

// ── One step of the conversation ───────────────────────────────────────────

const REFUSED_REPLY = "I can't help with that. Ask me to buy something from the Cafe, the Bookshop or the Market."
const TOO_LONG_REPLY = 'That took more room than I have. Try a shorter request.'
const TOO_MANY_STEPS_REPLY = 'I stopped there: that took more steps than one request may. What I bought is in the list below.'

const textOf = (message: Anthropic.Beta.BetaMessage) =>
  message.content
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim()

/**
 * Asks Claude until it answers in words or asks for purchases. Calls it may
 * not make (an unknown shop, or past MAX_BUYS) are answered here without a
 * trip to the page; the rest go to the page, with the conversation sealed.
 */
export async function advance(conversation: Conversation, create: CreateMessage, secret: Buffer): Promise<AssistantAnswer> {
  for (;;) {
    if (conversation.turns >= MAX_TURNS) return { reply: TOO_MANY_STEPS_REPLY }
    conversation.turns += 1
    const response = await create(assistantRequest(conversation.messages))
    // The whole turn goes back, thinking and fallback blocks included.
    conversation.messages.push({ role: 'assistant', content: response.content })
    const text = textOf(response)

    if (response.stop_reason === 'pause_turn') continue
    if (response.stop_reason === 'refusal') return { reply: REFUSED_REPLY }
    // A turn cut off by max_tokens can end in a half-written call: never run it.
    if (response.stop_reason === 'max_tokens') return { reply: TOO_LONG_REPLY }

    const calls = response.content.filter(
      (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use',
    )
    if (response.stop_reason !== 'tool_use' || calls.length === 0) {
      return { reply: text || 'I have nothing to add. Ask me to buy something.' }
    }

    let room = MAX_BUYS - conversation.buys
    conversation.pending = calls.map((call): Pending => {
      const asked = (call.input as { shop?: unknown } | null)?.shop
      const shop = isShopName(asked) ? asked : null
      if (call.name !== BUY_TOOL.name || !shop) {
        return { id: call.id, shop, skip: `There is no such shop. The shops are ${SHOP_NAMES.join(', ')}.` }
      }
      if (room <= 0) return { id: call.id, shop, skip: `Not bought: one request may buy at most ${MAX_BUYS} items.` }
      room -= 1
      return { id: call.id, shop }
    })

    const toBuy = conversation.pending.filter((call) => !call.skip)
    if (toBuy.length === 0) {
      addResults(conversation, [])
      continue
    }
    conversation.buys += toBuy.length
    return {
      token: seal(conversation, secret),
      calls: toBuy.map((call) => ({ id: call.id, shop: call.shop as ShopName })),
      note: text,
    }
  }
}

// ── Over HTTP: /api/agent-limits/assistant ─────────────────────────────────

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** A question is two to four calls, so this is a dozen or more questions an hour. */
const CALLS_PER_HOUR = 60
/** Every caller together, per server instance: a ceiling on what the assistant can spend. */
const CALLS_PER_DAY = 1_000
const callsByCaller = createWindowLimiter(CALLS_PER_HOUR, HOUR_MS)
const callsToday = createWindowLimiter(CALLS_PER_DAY, DAY_MS)

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const apiKey = () => process.env.ANTHROPIC_API_KEY?.trim() || null

let client: { key: string; create: CreateMessage } | null = null
function createFor(key: string): CreateMessage {
  if (client?.key !== key) {
    // One retry and a timeout that fits inside the route's 60 seconds.
    const anthropic = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 45_000 })
    client = { key, create: (params) => anthropic.beta.messages.create(params) }
  }
  return client.create
}

/** A browser may ask only from the page this server serves. Native callers send no Origin. */
function sameSite(req: Request): boolean {
  const origin = req.headers.get('origin')
  if (!origin) return true
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** GET: whether the assistant can answer here, for the page to say so. */
export function assistantStatus(): Response {
  return json({ ready: apiKey() !== null, model: ASSISTANT_MODEL })
}

/**
 * POST `{ question }` starts a conversation; POST `{ token, results }`
 * continues it with what the page bought. Both answer `{ reply }`, or
 * `{ token, calls, note }` when Claude wants purchases made first.
 */
export async function assistantPost(
  req: Request,
  options: { create?: CreateMessage; now?: () => number } = {},
): Promise<Response> {
  const key = apiKey()
  if (!key) return json({ error: 'The assistant is not set up on this server.' }, 503)
  if (!sameSite(req)) return json({ error: 'Origin not allowed' }, 403)

  const caller = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!callsByCaller.take(caller)) return json({ error: 'Too many questions from here. Try again within the hour.' }, 429)
  if (!callsToday.take('everyone')) {
    callsByCaller.give(caller)
    return json({ error: 'The assistant has answered all it can today. Try again tomorrow.' }, 429)
  }

  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_CHARS) return json({ error: 'The request is too large.' }, 413)
  const text = await req.text().catch(() => '')
  if (text.length > MAX_BODY_CHARS) return json({ error: 'The request is too large.' }, 413)
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return json({ error: 'Expected a JSON body.' }, 400)
  }

  const now = (options.now ?? Date.now)()
  const secret = secretFrom(key)
  let conversation: Conversation | null
  if ('question' in body) {
    const question = readQuestion(body.question)
    if (!question) return json({ error: `Ask in 1 to ${MAX_QUESTION_CHARS} characters.` }, 400)
    conversation = startConversation(question, now)
  } else if (typeof body.token === 'string') {
    const opened = unseal(body.token, secret, now)
    if (!opened) return json({ error: 'This conversation has expired. Ask again.' }, 400)
    conversation = addResults(opened, body.results)
    if (!conversation) return json({ error: 'There was nothing to report back on. Ask again.' }, 400)
  } else {
    return json({ error: 'Send a question.' }, 400)
  }

  try {
    return json(await advance(conversation, options.create ?? createFor(key), secret))
  } catch (error: unknown) {
    // The detail goes to the log; the page gets something a person can act on.
    console.error('[agent-limits assistant]', error instanceof Anthropic.APIError ? `${error.status} ${error.message}` : error)
    if (error instanceof Anthropic.RateLimitError) return json({ error: 'The assistant is busy right now. Try again in a minute.' }, 429)
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return json({ error: 'The assistant is not set up on this server.' }, 503)
    }
    return json({ error: 'The assistant could not answer just now. Try again in a moment.' }, 502)
  }
}
