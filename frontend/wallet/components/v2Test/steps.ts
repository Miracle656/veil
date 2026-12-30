/**
 * The eight steps of the v2 wallet's test (lib/v2/test.ts), in words: what each
 * one is for, and what came of it.
 */
import { explorer } from '@/components/defi/screen'
import type { Receipt } from '@/lib/v2/submit'
import {
  ALLOWANCE_XLM,
  FUND_XLM,
  checkPasskey,
  createMainAccount,
  createPrivateAccount,
  grantAllowance,
  payFromMain,
  payFromPrivate,
  revokeAllowance,
  shareNothing,
  useAllowance as spendAllowance,
  type PayResult,
  type Session,
} from '@/lib/v2/test'

export type StepId = 'check' | 'main' | 'payMain' | 'grant' | 'use' | 'revoke' | 'private' | 'payPrivate'

export interface Step {
  id: StepId
  title: string
  body: string
  /** The step this one builds on. */
  needs?: StepId
  /** The helper signs by itself, so nobody is asked for a passkey. */
  noPrompt?: true
  /** It can be done any number of times. */
  repeats?: true
  /** On the button. */
  go: string
  /** While it runs. */
  doing: string
  /** Over what came of it. */
  done: string
}

export const GROUPS: { title: string; steps: Step[] }[] = [
  {
    title: 'The wallet',
    steps: [
      {
        id: 'check',
        title: 'Check the passkey',
        body: 'Can it make this wallet’s other key, and two keys in one prompt? Nothing is sent to Stellar.',
        repeats: true,
        go: 'Check it',
        doing: 'Checking the passkey',
        done: 'This passkey can do it',
      },
      {
        id: 'main',
        title: 'Create the wallet',
        body: 'Everything it does needs two signatures: your passkey’s, and one made to hold against quantum computers (ML-DSA-65).',
        needs: 'check',
        go: 'Create the wallet',
        doing: 'Creating the wallet',
        done: 'The wallet is there',
      },
      {
        id: 'payMain',
        title: 'Pay from it',
        body: 'It sends 1 XLM. One prompt signs with both keys.',
        needs: 'main',
        repeats: true,
        go: 'Pay 1 XLM',
        doing: 'Paying 1 XLM',
        done: 'Paid, with no fee from the wallet',
      },
    ],
  },
  {
    title: 'A helper with an allowance',
    steps: [
      {
        id: 'grant',
        title: 'Give a helper an allowance',
        body: `A key of its own that may send up to ${ALLOWANCE_XLM} XLM a day from the wallet. Only you can grant this.`,
        needs: 'main',
        go: `Allow ${ALLOWANCE_XLM} XLM a day`,
        doing: 'Giving the allowance',
        done: 'The helper has its allowance',
      },
      {
        id: 'use',
        title: 'Let the helper pay',
        body: 'It sends 1 XLM. Then it tries to pass its limit, and to give itself more power. The wallet has to refuse both.',
        needs: 'grant',
        noPrompt: true,
        go: 'Let it try',
        doing: 'The helper is trying',
        done: 'It paid once, and was refused twice',
      },
      {
        id: 'revoke',
        title: 'Take the allowance away',
        body: 'Then the helper tries to pay once more, and has to be refused.',
        needs: 'use',
        go: 'Take it away',
        doing: 'Taking the allowance away',
        done: 'The helper can’t pay any more',
      },
    ],
  },
  {
    title: 'A private account',
    steps: [
      {
        id: 'private',
        title: 'Create a private account',
        body: 'A second account from the same passkey, with keys of its own. It shares none with the first.',
        needs: 'check',
        go: 'Create the account',
        doing: 'Creating the account',
        done: 'The private account is there',
      },
      {
        id: 'payPrivate',
        title: 'Pay from the private account',
        body: 'It sends 1 XLM, signed with its own keys.',
        needs: 'private',
        repeats: true,
        go: 'Pay 1 XLM',
        doing: 'Paying 1 XLM',
        done: 'Paid, with no fee from the account',
      },
    ],
  },
]

export const STEPS = GROUPS.flatMap(({ steps }) => steps)
export const numberOf = (id: StepId) => STEPS.findIndex((step) => step.id === id) + 1

/** `ok` is false for what should not have happened. The step has failed then. */
export type Line = { label: string; value: string; ok?: boolean; href?: string }
export type Result = {
  /** In the list of steps, in a few words. */
  said: string
  /** The transaction it was done in. */
  hash?: string
  lines: Line[]
}

const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-6)}`
const yes = (ok: boolean, good: string, bad: string): Pick<Line, 'value' | 'ok'> => ({ value: ok ? good : bad, ok })
const refused = (ok: boolean) => yes(ok, 'Refused', 'It went through: please report this')
const wallet = (label: string, address: string): Line => ({ label, value: short(address), href: explorer('contract', address, 'testnet') })

const receiptLines = ({ hash, feeXlm, paidBy, txBytes, instructions }: Receipt): Line[] => [
  { label: 'Transaction', value: short(hash), href: explorer('tx', hash, 'testnet') },
  { label: 'Network fee', value: `${feeXlm.toFixed(4)} XLM, ${paidBy ? 'paid by Veil' : 'paid by the test account'}` },
  { label: 'Size', value: `${(txBytes / 1024).toFixed(1)} KB, ${(instructions / 1e6).toFixed(1)} M instructions` },
]

function paid({ receipt, signMs, balanceXlm, spentXlm }: PayResult): Result {
  // What it cost the wallet besides the 1 XLM sent.
  const fee = Math.round((spentXlm - 1) * 1e7) / 1e7
  return {
    said: 'Sent 1 XLM.',
    hash: receipt.hash,
    lines: [
      { label: 'Fee taken from it', ...yes(fee === 0, 'None', `${fee} XLM: please report this`) },
      { label: 'It has now', value: `${balanceXlm} XLM` },
      ...receiptLines(receipt),
      { label: 'Signing took', value: `${signMs} ms` },
    ],
  }
}

/** Does the step, and says what came of it. */
export async function perform(id: StepId, session: Session): Promise<Result> {
  switch (id) {
    case 'check': {
      const { prf, twoOutputs, promptMs } = await checkPasskey(session)
      return {
        said: 'It can make the wallet’s keys.',
        lines: [
          { label: 'Can make keys', ...yes(prf, 'Yes', 'No') },
          { label: 'Two in one prompt', value: twoOutputs ? 'Yes' : 'No: finding accounts again takes more prompts' },
          { label: 'The prompt took', value: `${(promptMs / 1000).toFixed(1)} s` },
        ],
      }
    }
    case 'main': {
      const { address, deploy, keygenMs } = await createMainAccount(session)
      return {
        said: `Created, with ${FUND_XLM} test XLM.`,
        hash: deploy.hash,
        lines: [wallet('Wallet', address), ...receiptLines(deploy), { label: 'Making its other key took', value: `${keygenMs} ms` }],
      }
    }
    case 'payMain':
      return paid(await payFromMain(session))
    case 'grant': {
      const receipt = await grantAllowance(session)
      return { said: `${ALLOWANCE_XLM} XLM a day.`, hash: receipt.hash, lines: receiptLines(receipt) }
    }
    case 'use': {
      const { receipt, overLimitRefused, selfGrantRefused } = await spendAllowance(session)
      return {
        said: 'Paid once, refused twice.',
        hash: receipt.hash,
        lines: [
          { label: 'Paying past its limit', ...refused(overLimitRefused) },
          { label: 'Giving itself more power', ...refused(selfGrantRefused) },
          ...receiptLines(receipt),
        ],
      }
    }
    case 'revoke': {
      const { receipt, helperRefusedAfter } = await revokeAllowance(session)
      return { said: 'Refused afterwards.', hash: receipt.hash, lines: [{ label: 'The helper paying afterwards', ...refused(helperRefusedAfter) }, ...receiptLines(receipt)] }
    }
    case 'private': {
      const { address, deploy, keygenMs } = await createPrivateAccount(session, 0)
      return {
        said: `Created, with ${FUND_XLM} test XLM.`,
        hash: deploy.hash,
        lines: [
          wallet('Account', address),
          ...(session.main ? [{ label: 'Keys it shares with the wallet', ...yes(shareNothing(session, 0), 'None', 'Some: please report this') }] : []),
          ...receiptLines(deploy),
          { label: 'Making its keys took', value: `${keygenMs} ms` },
        ],
      }
    }
    case 'payPrivate':
      return paid(await payFromPrivate(session, 0))
  }
}
