import { describe, it, expect } from '@jest/globals'
import { StrKey } from '@stellar/stellar-sdk'
import { runAgent } from '../agent.js'
import {
  assertNoNin,
  containsNin,
  maskPhoneNumber,
  normalizeNigerianPhone,
  scrubLogMessage,
} from '../privacy.js'
import type { LlmProvider, LlmTurn } from '../llm.js'

// Plainly made-up test values: filler-byte addresses, zero-filled phone & NIN.
const WALLET_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 0x11))
const FEE_PAYER_ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 0x22))
const PLACEHOLDER_PHONE = '08030000000'
const PLACEHOLDER_INTL_PHONE = '+2348030000000'
const PLACEHOLDER_NIN = '00000000000'

function scriptedLlm(turns: LlmTurn[]): LlmProvider & { toolResults: { id: string; content: string }[][] } {
  const toolResults: { id: string; content: string }[][] = []
  return {
    label: 'scripted',
    toolResults,
    start() {
      let i = 0
      return {
        async next() {
          return turns[Math.min(i++, turns.length - 1)]
        },
        addToolResults(r) {
          toolResults.push(r)
        },
      }
    },
  }
}

describe('privacy guards (assertNoNin, scrubLogMessage, phone helpers)', () => {
  it('normalizes and masks Nigerian mobile numbers', () => {
    expect(normalizeNigerianPhone(PLACEHOLDER_PHONE)).toBe(PLACEHOLDER_PHONE)
    expect(normalizeNigerianPhone(PLACEHOLDER_INTL_PHONE)).toBe(PLACEHOLDER_PHONE)
    expect(normalizeNigerianPhone('12345')).toBeNull()
    expect(maskPhoneNumber(PLACEHOLDER_PHONE)).toBe('*******0000')
  })

  it('detects and rejects NIN fields and prose values', () => {
    expect(containsNin({ nin: PLACEHOLDER_NIN })).toBe(true)
    expect(containsNin({ nested: { national_id: PLACEHOLDER_NIN } })).toBe(true)
    expect(containsNin({ note: `my nin: ${PLACEHOLDER_NIN}` })).toBe(true)
    expect(containsNin({ provider: 'MTN', amount_ngn: 500 })).toBe(false)

    expect(() => assertNoNin({ nin: PLACEHOLDER_NIN })).toThrow(/NIN must never/)
    expect(() => assertNoNin({ provider: 'MTN', amount_ngn: 500 })).not.toThrow()
  })

  it('scrubs phone numbers, NIN references, secrets, and URLs from log messages', () => {
    const scrubbed = scrubLogMessage(
      `top-up error for ${PLACEHOLDER_PHONE} and ${PLACEHOLDER_INTL_PHONE} nin: ${PLACEHOLDER_NIN} https://rpc.example.invalid/key`,
      [PLACEHOLDER_PHONE],
    )
    expect(scrubbed).not.toContain(PLACEHOLDER_PHONE)
    expect(scrubbed).not.toContain('2348030000000')
    expect(scrubbed).not.toContain(PLACEHOLDER_NIN)
    expect(scrubbed).not.toContain('rpc.example.invalid')
  })
})

describe('recurring airtime assistant tools', () => {
  it('prepares an airtime top-up within main limits and opens the Assistant allowance screen', async () => {
    const llm = scriptedLlm([
      {
        text: '',
        toolCalls: [
          {
            id: 'c1',
            name: 'prepare_recurring_topup',
            input: {
              provider: 'MTN',
              phone_number: PLACEHOLDER_PHONE,
              amount_ngn: 500,
              every_days: 7,
            },
          },
        ],
      },
      { text: 'Open the Assistant allowance screen to save this weekly airtime top-up.', toolCalls: [] },
    ])

    const res = await runAgent(
      `Top up my MTN line ${PLACEHOLDER_PHONE} with 500 naira every week`,
      WALLET_CONTRACT,
      [],
      FEE_PAYER_ACCOUNT,
      undefined,
      llm,
    )

    expect(res.screenIntent).toEqual({
      screen: 'assistant_allowance',
      title: 'Assistant allowance',
    })
    const toolContent = llm.toolResults[0][0].content
    expect(toolContent).toContain('assistant_allowance_screen_ready')
    // The button opens a blank form. The model must be told so, or it tells
    // the user a plan is waiting there.
    expect(toolContent).toContain('"screenFilledIn":false')
    expect(toolContent).toContain('NOT filled in')
    expect(toolContent).toContain('Nothing has been saved')
    expect(toolContent).toContain('*******0000')
    expect(toolContent).toContain('"coin":"usdc"')
    expect(toolContent).not.toContain(PLACEHOLDER_PHONE)
  })

  it('rejects amounts above ₦5,000, unsupported intervals, and NIN inputs without opening the screen', async () => {
    const llm = scriptedLlm([
      {
        text: '',
        toolCalls: [
          {
            id: 'c_over',
            name: 'prepare_recurring_topup',
            input: {
              provider: 'MTN',
              phone_number: PLACEHOLDER_PHONE,
              amount_ngn: 10_000,
              every_days: 7,
            },
          },
          {
            id: 'c_interval',
            name: 'prepare_recurring_topup',
            input: {
              provider: 'MTN',
              phone_number: PLACEHOLDER_PHONE,
              amount_ngn: 500,
              every_days: 14,
            },
          },
          {
            id: 'c_nin',
            name: 'prepare_recurring_topup',
            input: {
              provider: 'MTN',
              phone_number: PLACEHOLDER_PHONE,
              amount_ngn: 500,
              every_days: 7,
              nin: PLACEHOLDER_NIN,
            },
          },
        ],
      },
      { text: 'Those values are not allowed.', toolCalls: [] },
    ])

    const res = await runAgent('Set up a top-up', WALLET_CONTRACT, [], FEE_PAYER_ACCOUNT, undefined, llm)
    expect(res.screenIntent).toBeUndefined()
    expect(llm.toolResults[0][0].content).toContain('5,000')
    expect(llm.toolResults[0][1].content).toContain('1, 7, or 30')
    expect(llm.toolResults[0][2].content).toContain('NIN must never')
  })

  it('lists recurring top-ups as read-only and cancels by opening the Assistant allowance screen', async () => {
    const llmList = scriptedLlm([
      { text: '', toolCalls: [{ id: 'c_list', name: 'list_recurring_topups', input: {} }] },
      { text: 'Your repeating airtime plans are kept on the Assistant allowance screen.', toolCalls: [] },
    ])
    const listRes = await runAgent('List my top-up plans', WALLET_CONTRACT, [], FEE_PAYER_ACCOUNT, undefined, llmList)
    expect(listRes.screenIntent).toBeUndefined()
    expect(llmList.toolResults[0][0].content).toContain('Assistant allowance screen')

    const llmCancel = scriptedLlm([
      { text: '', toolCalls: [{ id: 'c_cancel', name: 'cancel_recurring_topup', input: {} }] },
      { text: 'Open the Assistant allowance screen to cancel your plan.', toolCalls: [] },
    ])
    const cancelRes = await runAgent('Cancel my weekly top-up', WALLET_CONTRACT, [], FEE_PAYER_ACCOUNT, undefined, llmCancel)
    expect(cancelRes.screenIntent).toEqual({
      screen: 'assistant_allowance',
      title: 'Assistant allowance',
    })
  })
})
