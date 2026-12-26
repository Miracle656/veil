import { feeWords } from '../words';

it('a fee has two places and is never shown smaller than it is', () => {
  expect(feeWords('0.0924112', 'usdc')).toBe('0.10 USDC');
  expect(feeWords('0.0700000', 'USDC')).toBe('0.07 USDC');
  expect(feeWords('0.0700001', 'USDC')).toBe('0.08 USDC');
  expect(feeWords(1.15, 'USDC')).toBe('1.15 USDC');
  expect(feeWords('5', 'USDC')).toBe('5.00 USDC');
});
