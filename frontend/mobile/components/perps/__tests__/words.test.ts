import { resultWords } from '../sheets';
import { dayWords, dollars, gets, plain, signed } from '../words';

jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));

it('says a price as a market shows it', () => {
  expect(dollars('0.12061')).toBe('$0.12061');
  expect(dollars('112004.50')).toBe('$112,004.50');
});

it('never says more than there is, nor that a small loss is none', () => {
  expect(gets(49_999_999n)).toBe('4.99');
  expect(gets(-5n)).toBe('0.00');
  expect(gets(12_000n)).toBe('0.0012');
  expect(signed(1_000_000n)).toBe('+0.10');
  expect(signed(-12_500_000n)).toBe('−1.25');
  expect(signed(-12_000n)).toBe('−0.0012');
  expect(signed(0n)).toBe('0.00');
});

it('leaves empty decimals out of what was typed', () => {
  expect(plain(50_000_000n)).toBe('5');
  expect(plain(100_000_000n)).toBe('10');
  expect(plain(25_000_000n)).toBe('2.5');
});

it('says the day, or nothing when it is not known', () => {
  expect(dayWords(6.158)).toBe('+6.16% in 24 hours');
  expect(dayWords(-0.4)).toBe('−0.40% in 24 hours');
  expect(dayWords(null)).toBeNull();
});

it('says what came back so that it adds up', () => {
  expect(resultWords(49_499_987n, 50_000_000n)).toContain('You put in 5 USDC and lost 0.0501, fees included.');
  expect(resultWords(50_500_000n, 50_000_000n)).toContain('You put in 5 USDC and gained 0.05, fees included.');
  expect(resultWords(50_000_000n, 50_000_000n)).toContain('got the same back');
  expect(resultWords(0n, 50_000_000n)).toBe('Nothing was left of it.');
});
