import { EXAMPLES, handOff, readSend } from '../handOff';

const contacts = [{ id: '1', name: 'Ada', address: 'GADA' }, { id: '2', name: 'Mama Kemi', address: 'GKEMI' }];
const on = (network: 'testnet' | 'mainnet', asked = '') => ({ asked, contacts, network });

describe('what was asked to be sent', () => {
  it.each([
    ['Send 5 XLM to Ada', { amount: '5', code: 'XLM', to: contacts[0] }],
    ['please send 2.5 usdc to mama kemi.', { amount: '2.5', code: 'USDC', to: contacts[1] }],
    ['Send 5 XLM to Bola', { amount: '5', code: 'XLM' }],
    ['Send to Ada', { to: contacts[0] }],
    ['What did I spend?', {}],
  ])('%s', (asked, want) => expect(readSend(asked, contacts)).toEqual(want));
});

describe('where an answer leads', () => {
  it('fills Send in with what was typed, and names it on the button', () => {
    expect(handOff({ response: '', screenIntent: { screen: 'send', title: 'Send' } }, on('testnet', 'Send 5 XLM to Ada'))).toEqual({
      label: 'Open Send: 5 XLM to Ada',
      to: { pathname: '/send', params: { amount: '5', asset: 'XLM', to: 'GADA' } },
    });
  });

  it('gives an asset its issuer, and leaves one it does not know to Send', () => {
    const usdc = handOff({ response: '', screenIntent: { screen: 'send', title: 'Send' } }, on('testnet', 'Send 5 USDC to Ada'));
    expect(usdc).toMatchObject({ to: { params: { asset: 'USDC', issuer: expect.stringMatching(/^G/) } } });
    const doge = handOff({ response: '', screenIntent: { screen: 'send', title: 'Send' } }, on('testnet', 'Send 5 DOGE to Ada'));
    expect(doge).toEqual({ label: 'Open Send to Ada', to: { pathname: '/send', params: { to: 'GADA' } } });
  });

  it('opens Swap with both sides', () => {
    expect(handOff({ response: '', swapIntent: { from: 'XLM', to: 'USDC', amount: '10' } }, on('testnet'))).toEqual({
      label: 'Open Swap: 10 XLM to USDC',
      to: { pathname: '/swap', params: { from: 'XLM', to: 'USDC', amount: '10' } },
    });
  });

  it('has no button for cashing out test money, nor for a screen the app has not', () => {
    const cashOutIntent = { amountNGN: 5000, rate: 1600 };
    expect(handOff({ response: '', cashOutIntent }, on('testnet'))).toEqual({ instead: 'Cash out works with real money only.' });
    expect(handOff({ response: '', cashOutIntent }, on('mainnet'))).toMatchObject({ label: 'Open Cash out: ₦5,000', to: '/cash-out' });
    expect(handOff({ response: '', screenIntent: { screen: 'vault', title: 'Vault' } }, on('mainnet'))).toEqual({ instead: expect.stringContaining('web wallet') });
  });

  it('leaves a payment that is to be approved to its own block', () => {
    expect(handOff({ response: 'x', pendingTxXdr: 'AAAA' }, on('mainnet'))).toBeNull();
  });
});

it('asks nothing about somebody’s money where the assistant cannot see it', () => {
  expect(EXAMPLES.testnet('Ada').join(' ')).not.toMatch(/spend|balance/);
});
