export const PRICE_MOVED = 'The price has moved, so nothing was sent.';

/** The exchange gives less now than was shown, so nothing was sent. services/swap.ts shows the new price then. */
export class PriceMoved extends Error {
  constructor() {
    super(PRICE_MOVED);
    this.name = 'PriceMoved';
  }
}
