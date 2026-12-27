/**
 * Every request of the app has an end. Here React Native's own XMLHttpRequest runs, with
 * `fetch` and the Stellar SDK's axios on top of it as on a phone, and the phone's network
 * code is a stand-in that writes down the limit it is told and never gets an answer.
 */
const mockTold: { url: unknown; limit: unknown }[] = [];
const mockHeard = new Map<string, Set<(args: unknown[]) => void>>();
const mockHear = (name: string, hear: (args: unknown[]) => void) => {
  const all = mockHeard.get(name) ?? new Set();
  mockHeard.set(name, all.add(hear));
  return { remove: () => void all.delete(hear) };
};
const mockSend = (args: unknown[]) => {
  mockTold.push({ url: args[2], limit: args[7] });
  (args[8] as (request: number) => void)(mockTold.length);
};
jest.mock('react-native/Libraries/Network/RCTNetworking', () => ({
  __esModule: true,
  default: { addListener: mockHear, sendRequest: (...args: unknown[]) => mockSend(args), abortRequest: () => undefined },
}));
jest.mock('@walletconnect/react-native-compat', () => ({}));
jest.mock('react-native-get-random-values', () => ({}));
jest.mock('react-native-url-polyfill/auto', () => ({}));

/* eslint-disable @typescript-eslint/no-require-imports */
const phone = globalThis as unknown as { XMLHttpRequest: unknown; fetch: unknown };
const own = { XMLHttpRequest: phone.XMLHttpRequest, fetch: phone.fetch };
phone.XMLHttpRequest = require('react-native/Libraries/Network/XMLHttpRequest').default;
require('../polyfills');
const ask = require('whatwg-fetch').fetch as typeof fetch;
const { Horizon, rpc } = require('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
const { errorMessage } = require('../errorMessage') as typeof import('../errorMessage');
const { say } = require('../../services/say') as typeof import('../../services/say');
/* eslint-enable @typescript-eslint/no-require-imports */

afterAll(() => void Object.assign(phone, own));
beforeEach(() => void (mockTold.length = 0));

const asked = async () => {
  for (let i = 0; i < 50 && !mockTold.length; i++) await new Promise((next) => setTimeout(next, 5));
  return mockTold[0];
};
/** How the phone ends a request whose time is up. Android does not say that it was the time, iPhone does. */
const ENDS = [['timeout'], ['timeout', true]];

it.each<[string, () => Promise<unknown>, string]>([
  ['a question to Veil', () => ask('https://veil.example/names'), 'There was no answer just now. Check your connection, then try again in a moment.'],
  ['a question to Horizon', () => new Horizon.Server('https://horizon.example').ledgers().limit(1).call(), 'Stellar did not answer just now. Try again in a moment.'],
  ['a question to the network', () => new rpc.Server('https://rpc.example').getLatestLedger(), 'Stellar did not answer just now. Try again in a moment.'],
])('ends %s after 90 seconds, and says so in words', async (_, question, words) => {
  for (const how of ENDS) {
    mockTold.length = 0;
    const end = question().then(() => 'answered', (error: unknown) => error);
    expect((await asked()).limit).toBe(90_000);
    mockHeard.get('didCompleteNetworkResponse')?.forEach((hear) => hear([mockTold.length, ...how]));
    const error = await end;
    expect(errorMessage(error)).toBe(words);
    expect(say(error)).toBe('Stellar did not answer just now. Check your connection, then try again in a moment.');
  }
});

it('leaves a request the limit that it has of its own', () => {
  const request = new XMLHttpRequest();
  request.open('GET', 'https://veil.example');
  request.timeout = 5_000;
  request.send();
  expect(mockTold).toEqual([{ url: 'https://veil.example', limit: 5_000 }]);
});
