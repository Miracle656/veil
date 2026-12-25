import type { SentFromYield } from '../../services/yieldSent';

/** What the sheets of Yield tell the screen behind them. */
export interface Ends {
  /** Something is being sent: the sheet cannot be closed, and nothing is read meanwhile. */
  hold: (busy: boolean) => void;
  /** It went through: close, and say so. */
  done: (words: string, link: string | null) => void;
  /** The network did not confirm it. */
  unsure: (sent: SentFromYield | null) => void;
  /** Read everything again, and stay open. */
  again: () => void;
}
