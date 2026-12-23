import { consumeCashOutHandoff, openCashOutHandoff, setCashOutHandoff } from '../cashOutHandoff';

describe('cash-out hand-off', () => {
  afterEach(() => {
    consumeCashOutHandoff();
  });

  it('keeps only the amount and rate in memory and consumes them once', () => {
    setCashOutHandoff({ amountNGN: 25_000, rate: 1_500 });

    expect(consumeCashOutHandoff()).toEqual({ amountNGN: 25_000, rate: 1_500 });
    expect(consumeCashOutHandoff()).toBeNull();
  });

  it('sets the hand-off before navigating, without passing cash-out data to navigation', () => {
    const intent = { amountNGN: 5_000, rate: 1_500 };
    const navigate = jest.fn(() => {
      expect(consumeCashOutHandoff()).toEqual(intent);
    });

    expect(openCashOutHandoff(intent, 'mainnet', navigate)).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith();
  });

  it('does not set a hand-off or navigate on testnet', () => {
    const navigate = jest.fn();

    expect(openCashOutHandoff({ amountNGN: 5_000, rate: 1_500 }, 'testnet', navigate)).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(consumeCashOutHandoff()).toBeNull();
  });
});
